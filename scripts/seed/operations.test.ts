import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { toDecimal } from "../../src/domain/money";
import { presetPeriod } from "../../src/domain/reports";
import { createTestDb, type TestDb } from "../../src/server/db/testing";
import type { Db } from "../../src/server/db/types";
import { getCustomerAccountSummary } from "../../src/server/services/accounts";
import { getDebtorsReport, getSalesKpis } from "../../src/server/services/reports";

import { OPENING_BALANCES, PAYER_PROFILES } from "./data/operations";
import { seedDatabase, type SeedSummary } from "./seed";

// The whole demo (master data + two months of operations through the real services) on PGlite,
// with a fixed "now" and a reduced share of the random daily traffic: the scripted scenario
// (stockpiles, credit notes, pending CAE, debtors...) is complete at any scale.
const NOW = new Date("2026-11-27T20:00:00Z"); // Friday 17:00 in Argentina
const TODAY = "2026-11-27";
/** The reports' "Ãºltimos 60 dÃ­as": the seed's window must be exactly these days. */
const LAST_60_DAYS = presetPeriod("last_60_days", TODAY);
const WINDOW_START = LAST_60_DAYS.from;
const SCALE = 0.2;
const SEED_TIMEOUT_MS = 600_000;

let first: TestDb;
let second: TestDb;
let db: Db;
let summary: SeedSummary;
let secondSummary: SeedSummary;

async function rows<T>(query: ReturnType<typeof sql>): Promise<T[]> {
  return ((await db.execute(query)) as unknown as { rows: T[] }).rows;
}

/** What identifies the demo apart from ids: every document with its numbers and amounts. */
async function fingerprint(target: Db): Promise<string> {
  const result = (await target.execute(sql`
    select type, letter, point_of_sale, number, date::text, status, customer_id, user_id, total,
      is_stockpile, returns_goods, payment_term, cae
    from documents order by id`)) as unknown as { rows: unknown[] };
  return JSON.stringify(result.rows);
}

beforeAll(async () => {
  first = await createTestDb();
  second = await createTestDb();
  db = first.db;
  summary = await seedDatabase(first.db, { now: NOW, scale: SCALE });
  secondSummary = await seedDatabase(second.db, { now: NOW, scale: SCALE });
}, SEED_TIMEOUT_MS);

afterAll(async () => {
  await first?.close();
  await second?.close();
});

describe("operations seed", () => {
  it("is deterministic: two runs give the same documents, counts and totals", async () => {
    expect(secondSummary.operations).toEqual(summary.operations);
    expect(await fingerprint(second.db)).toBe(await fingerprint(first.db));
  });

  it("loads a plausible demo", () => {
    const { operations } = summary;
    expect(operations.documents["invoice pending_cae"]).toBe(3);
    expect(operations.documents["invoice voided"]).toBe(1);
    expect(operations.documents["credit_note authorized"]).toBe(7);
    expect(operations.documents["quote draft"]).toBe(2);
    expect(operations.documents["delivery_note voided"]).toBe(1);
    // Six stockpile customers in the scenario; one already withdrew everything, so five still
    // have something pending (what the app lists in Acopios).
    expect(operations.stockpileCustomers).toBe(6);
    expect(operations.stockpileCustomersPending).toBe(5);
    expect(operations.stockpileShortages).toBeGreaterThanOrEqual(1);
    expect(operations.pendingDeliveries).toBeGreaterThanOrEqual(8);
    expect(operations.pendingDeliveries).toBeLessThanOrEqual(12);
    expect(operations.deliveredNotInvoiced).toBe(3);
    expect(operations.customersWithCredit).toBeGreaterThanOrEqual(1);
    expect(operations.articlesWithNegativeStock).toBeGreaterThanOrEqual(2);
    expect(toDecimal(operations.receivables).greaterThan(5_000_000)).toBe(true);
  });

  it("every account movement comes from its document, or is an intended opening balance", async () => {
    // Per document: an AUTHORIZED invoice moves the account once by +total, an authorized credit
    // note once by âˆ’total, an issued receipt once by âˆ’total, a voided receipt twice (âˆ’total and
    // its reversal +total). Nothing else (quotes, delivery notes, pending or rejected invoices).
    const wrong = await rows<{ id: number; type: string; status: string }>(sql`
      with m as (
        select a.document_id, count(*)::int as n, sum(a.amount) as total, min(a.amount) as low,
          max(a.amount) as high, bool_and(a.customer_id = d.customer_id) as same_customer
        from account_movements a join documents d on d.id = a.document_id
        group by a.document_id)
      select d.id, d.type::text as type, d.status::text as status from documents d
      left join m on m.document_id = d.id
      where coalesce(m.n, 0) <> case
          when d.type in ('invoice', 'credit_note') and d.status = 'authorized' then 1
          when d.type = 'receipt' and d.status = 'issued' then 1
          when d.type = 'receipt' and d.status = 'voided' then 2
          else 0 end
        or coalesce(m.total, 0) <> case
          when d.type = 'invoice' and d.status = 'authorized' then d.total
          when d.type = 'credit_note' and d.status = 'authorized' then -d.total
          when d.type = 'receipt' and d.status = 'issued' then -d.total
          else 0 end
        or (d.type = 'receipt' and d.status = 'voided' and (m.low <> -d.total or m.high <> d.total))
        or m.same_customer = false`);
    expect(wrong).toEqual([]);

    // The only movements without a document are the opening balances the seed imports.
    const undocumented = await rows<{ legal_name: string; amount: string }>(sql`
      select c.legal_name, m.amount::text as amount from account_movements m
      join customers c on c.id = m.customer_id where m.document_id is null order by c.legal_name`);
    expect(undocumented).toEqual(
      OPENING_BALANCES.map((balance) => ({ legal_name: balance.customer, amount: balance.amount })).sort((a, b) =>
        a.legal_name < b.legal_name ? -1 : 1,
      ),
    );
  });

  it("every balance equals its documents plus its opening balance and splits as T16 defines", async () => {
    const balances = await rows<{ customer_id: number; legal_name: string; documents: string; balance: string }>(sql`
      select c.id as customer_id, c.legal_name, coalesce(sum(case
          when d.type = 'invoice' and d.status = 'authorized' then d.total
          when d.type = 'credit_note' and d.status = 'authorized' then -d.total
          when d.type = 'receipt' and d.status = 'issued' then -d.total
          else 0 end), 0)::text as documents, b.balance::text as balance
      from customers c
      join account_balances b on b.customer_id = c.id
      left join documents d on d.customer_id = c.id
      group by c.id, c.legal_name, b.balance order by c.id`);
    const opening = new Map(OPENING_BALANCES.map((row) => [row.customer, row.amount]));
    const mismatches = balances.filter(
      (row) => !toDecimal(row.documents).plus(opening.get(row.legal_name) ?? 0).equals(toDecimal(row.balance)),
    );
    expect(mismatches).toEqual([]);

    for (const { customer_id: customerId, balance } of balances) {
      const account = (await getCustomerAccountSummary(db, customerId, { today: TODAY }))!;
      const credit = toDecimal(account.customerCredit);
      const debt = toDecimal(account.undocumentedDebt);
      expect(credit.isNegative() || debt.isNegative()).toBe(false);
      expect(toDecimal(account.openTotal).minus(credit).plus(debt).equals(toDecimal(balance))).toBe(true);
    }
  });

  it("debtors age across the buckets, two carry debt from before the window", async () => {
    const report = await getDebtorsReport(db, { today: TODAY });
    const debtors = Object.entries(PAYER_PROFILES)
      .filter(([, profile]) => profile === "debtor")
      .map(([name]) => name);
    const rowsOf = report.rows.filter((row) => debtors.includes(row.legalName));
    expect(rowsOf).toHaveLength(debtors.length);
    expect(rowsOf.some((row) => toDecimal(row.aging.d0_30).greaterThan(0))).toBe(true);
    expect(rowsOf.some((row) => toDecimal(row.aging.d31_60).greaterThan(0))).toBe(true);
    expect(report.rows.filter((row) => toDecimal(row.undocumentedDebt).greaterThan(0))).toHaveLength(2);
  });

  it("stock moves only with delivery notes, returning credit notes and the opening count", async () => {
    // Per document and article, what its items say the stock must have moved: an issued delivery
    // note âˆ’quantity, a voided one nets to zero (out and back), an authorized credit note that
    // returns goods +quantity. Any other document: no stock movement.
    const wrong = await rows<{ document_id: number; article_id: number }>(sql`
      with expected as (
        select d.id as document_id, i.article_id, sum(case
            when d.type = 'delivery_note' and d.status = 'issued' then -i.quantity
            when d.type = 'credit_note' and d.status = 'authorized' and d.returns_goods then i.quantity
            else 0 end) as quantity
        from documents d join document_items i on i.document_id = d.id
        group by d.id, i.article_id),
      moved as (
        select document_id, article_id, sum(quantity) as quantity
        from stock_movements where document_id is not null group by document_id, article_id)
      select coalesce(e.document_id, m.document_id) as document_id, coalesce(e.article_id, m.article_id) as article_id
      from expected e full join moved m on m.document_id = e.document_id and m.article_id = e.article_id
      where coalesce(e.quantity, 0) <> coalesce(m.quantity, 0)`);
    expect(wrong).toEqual([]);

    const reasons = await rows<{ type: string; reason: string }>(sql`
      select distinct d.type::text as type, m.reason::text as reason
      from stock_movements m join documents d on d.id = m.document_id order by 1, 2`);
    expect(reasons).toEqual([
      { type: "credit_note", reason: "return" },
      { type: "delivery_note", reason: "delivery_note" },
    ]);

    // The voided delivery note did take its goods out before giving them back.
    const voided = await rows<{ n: number }>(sql`
      select count(m.id)::int as n from documents d join stock_movements m on m.document_id = d.id
      where d.type = 'delivery_note' and d.status = 'voided' and m.quantity < 0`);
    expect(Number(voided[0]!.n)).toBeGreaterThan(0);

    // Without a document: only the opening count, the day before the window.
    const undocumented = await rows<{ reason: string; count: number; last: string }>(sql`
      select reason::text as reason, count(*)::int as count,
        max((created_at at time zone 'America/Argentina/Buenos_Aires')::date)::text as last
      from stock_movements where document_id is null group by reason`);
    expect(undocumented).toHaveLength(1);
    expect(undocumented[0]!.reason).toBe("opening");
    expect(Number(undocumented[0]!.count)).toBeGreaterThan(250);
    expect(undocumented[0]!.last < WINDOW_START).toBe(true);
  });

  it("stockpiles owe what was invoiced minus what was delivered and credited; nothing below zero", async () => {
    // From the documents only, per stockpile document and article: + items of an authorized
    // stockpile invoice, âˆ’ items of an authorized stockpile credit note, âˆ’ items of an issued
    // stockpile delivery (a voided one gives back what it took: nets to zero).
    const signed = sql`sum(case
        when d.type = 'invoice' and d.status = 'authorized' then i.quantity
        when d.type = 'credit_note' and d.status = 'authorized' then -i.quantity
        when d.type = 'delivery_note' and d.status = 'issued' then -i.quantity
        else 0 end)`;
    const byDocument = await rows<{ document_id: number; article_id: number }>(sql`
      with expected as (
        select d.id as document_id, i.article_id, ${signed} as quantity
        from documents d join document_items i on i.document_id = d.id
        where d.is_stockpile group by d.id, i.article_id),
      moved as (
        select document_id, article_id, sum(quantity) as quantity
        from stockpile_movements group by document_id, article_id)
      select coalesce(e.document_id, m.document_id) as document_id, coalesce(e.article_id, m.article_id) as article_id
      from expected e full join moved m on m.document_id = e.document_id and m.article_id = e.article_id
      where coalesce(e.quantity, 0) <> coalesce(m.quantity, 0)`);
    expect(byDocument).toEqual([]);

    const byCustomer = await rows<{ customer_id: number; article_id: number }>(sql`
      with expected as (
        select d.customer_id, i.article_id, ${signed} as quantity
        from documents d join document_items i on i.document_id = d.id
        where d.is_stockpile group by d.customer_id, i.article_id)
      select coalesce(e.customer_id, p.customer_id) as customer_id, coalesce(e.article_id, p.article_id) as article_id
      from expected e full join pending_stockpile p on p.customer_id = e.customer_id and p.article_id = e.article_id
      where coalesce(e.quantity, 0) <> coalesce(p.quantity, 0) or p.quantity < 0`);
    expect(byCustomer).toEqual([]);
    const owed = await rows<{ count: number }>(sql`select count(*)::int as count from pending_stockpile where quantity > 0`);
    expect(Number(owed[0]!.count)).toBeGreaterThan(5);
  });

  it("the sales report of the last 60 days equals authorized invoices minus credit notes", async () => {
    expect(LAST_60_DAYS.days).toBe(60);
    const kpis = await getSalesKpis(db, { from: LAST_60_DAYS.from, to: LAST_60_DAYS.to });
    const [expected] = await rows<{ total: string }>(sql`
      select coalesce(sum(case when type = 'invoice' then total else -total end), 0)::numeric(18, 2)::text as total
      from documents where type in ('invoice', 'credit_note') and status = 'authorized'`);
    expect(kpis.total).toBe(expected!.total);
    expect(kpis.creditNoteCount).toBe(7);
  });

  it("numbers are consecutive per type and letter, fiscal documents have their CAE and attempt", async () => {
    const gaps = await rows<{ type: string }>(sql`
      select type, letter from documents where number is not null
      group by type, letter, point_of_sale
      having count(*) <> max(number) or count(distinct number) <> count(*) or min(number) <> 1`);
    expect(gaps).toEqual([]);
    const fiscal = await rows<{ id: number }>(sql`
      select d.id from documents d
      where d.type in ('invoice', 'credit_note') and d.status = 'authorized'
        and (d.cae is null or not exists (
          select 1 from document_authorization_attempts a where a.document_id = d.id and a.number = d.number))`);
    expect(fiscal).toEqual([]);
    const rejected = await rows<{ number: number | null }>(
      sql`select number from documents where type = 'invoice' and status = 'voided'`,
    );
    expect(rejected).toEqual([{ number: null }]);
  });

  it("nothing is dated in the future or on a Sunday; movements follow the document dates", async () => {
    const wrong = await rows<{ id: number }>(sql`
      select id from documents where date > ${TODAY}::date or extract(dow from date) = 0
        or date < ${WINDOW_START}::date`);
    expect(wrong).toEqual([]);
    const future = await rows<{ count: number }>(sql`
      select (
        (select count(*) from documents where created_at > ${NOW.toISOString()}::timestamptz) +
        (select count(*) from stock_movements where created_at > ${NOW.toISOString()}::timestamptz) +
        (select count(*) from account_movements where created_at > ${NOW.toISOString()}::timestamptz)
      )::int as count`);
    expect(Number(future[0]!.count)).toBe(0);
    // A document's movements are written on its own business day.
    const offDay = await rows<{ id: number }>(sql`
      select d.id from documents d join stock_movements m on m.document_id = d.id
      where d.status <> 'voided' and m.quantity < 0 and d.type = 'delivery_note'
        and (m.created_at at time zone 'America/Argentina/Buenos_Aires')::date <> d.date`);
    expect(offDay).toEqual([]);
  });

  it("price history moves inside the window (supplier import and bulk increase)", async () => {
    const changes = await rows<{ source: string }>(sql`
      select distinct source::text as source from price_history
      where (created_at at time zone 'America/Argentina/Buenos_Aires')::date >= ${WINDOW_START}::date
      order by 1`);
    expect(changes.map((row) => row.source)).toEqual(["bulk", "import"]);
  });
});
