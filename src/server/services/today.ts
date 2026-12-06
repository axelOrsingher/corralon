import { sql, type SQL } from "drizzle-orm";

import { BUSINESS_TIME_ZONE, businessDate, isoDateDiffInDays } from "@/domain/dates";
import { toDecimal } from "@/domain/money";
import { addDaysToIsoDate, averageOf } from "@/domain/reports";
import {
  COOLING_LOOKBACK_DAYS,
  COOLING_MIN_INVOICES,
  COOLING_QUIET_DAYS,
  IDLE_STOCKPILE_DAYS,
  type InboxEntry,
  OVERDUE_DEBT_DAYS,
  STALE_QUOTE_MAX_DAYS,
  STALE_QUOTE_MIN_DAYS,
} from "@/domain/today-inbox";
import type { DocumentLetter } from "@/domain/types";
import type { Db } from "@/server/db/types";

import { documentLabel } from "./documents";
import { getDebtorsReport } from "./reports";
import { listPendingByArticle, valueAtTodaysPrice } from "./stockpiles";

// The "Hoy" inbox (DECISIONES 94), read-only. Every proposal comes from a fixed rule over the
// data (thresholds in src/domain/today-inbox.ts), reusing the reports' definitions where they
// exist: debts from `getDebtorsReport` (T16 / T20), shortages from `listPendingByArticle` (T17).
// No AI, nothing stored: the dismissals live in the browser for the day. The selection (limits,
// order) runs on the page, after removing the dismissed proposals.

/** Candidates of each kind read from the database; the inbox shows at most 3 of a kind. */
const CANDIDATES_PER_KIND = 10;

interface CustomerRef {
  customerId: number;
  legalName: string;
  phone: string | null;
}

export type TodayCandidate =
  | (InboxEntry & {
      kind: "pending_cae";
      /** Invoices and credit notes waiting for their CAE. */
      count: number;
    })
  | (InboxEntry &
      CustomerRef & {
        kind: "overdue_debt";
        /** Balance of the current account (`amount` too). */
        balance: string;
        oldestOpenDate: string;
        oldestOpenDays: number;
        lastPaymentDate: string | null;
      })
  | (InboxEntry &
      CustomerRef & {
        kind: "stale_quote";
        documentId: number;
        /** "Presupuesto X 0001-00000012". */
        label: string;
        date: string;
        days: number;
      })
  | (InboxEntry & {
      kind: "stockpile_shortage";
      articleId: number;
      code: string;
      description: string;
      unitCode: string;
      pending: string;
      stock: string;
      shortage: string;
      customers: number;
    })
  | (InboxEntry &
      CustomerRef & {
        kind: "idle_stockpile";
        pendingArticles: number;
        lastMovementDate: string;
        days: number;
      })
  | (InboxEntry &
      CustomerRef & {
        kind: "cooling_customer";
        /** Invoices in the lookback window and their total. */
        invoiceCount: number;
        purchasesTotal: string;
        lastInvoiceDate: string;
        days: number;
      });

export interface TodayInbox {
  today: string;
  /** Unsorted and uncapped: `selectInboxEntries` decides what is shown. */
  candidates: TodayCandidate[];
}

/** Rows of a raw query (node-postgres and PGlite both return `{ rows }`). */
async function rowsOf<T>(db: Db, query: SQL): Promise<T[]> {
  const result = (await db.execute(query)) as unknown as { rows: T[] };
  return result.rows;
}

/**
 * Every proposal of the day. Each rule reads on its own (the debtors report already runs in its
 * own snapshot): two proposals may come from moments a few milliseconds apart, which is fine for
 * suggestions; each one links to the screen with the current figures.
 */
export async function getTodayInbox(db: Db, options: { today?: string } = {}): Promise<TodayInbox> {
  const today = options.today ?? businessDate();
  const groups = await Promise.all([
    pendingCae(db),
    overdueDebts(db, today),
    staleQuotes(db, today),
    stockpileShortages(db),
    idleStockpiles(db, today),
    coolingCustomers(db, today),
  ]);
  return { today, candidates: groups.flat() };
}

async function pendingCae(db: Db): Promise<TodayCandidate[]> {
  const [row] = await rowsOf<{ count: number; total: string }>(
    db,
    sql`select count(*)::int as count,
        coalesce(sum(case when type = 'credit_note' then -total else total end), 0)::numeric(18, 2)::text as total
      from documents where type in ('invoice', 'credit_note') and status = 'pending_cae'`,
  );
  const count = Number(row?.count ?? 0);
  if (count === 0) return [];
  return [{ kind: "pending_cae", key: "pending_cae", amount: row?.total ?? "0.00", count }];
}

/** Customers whose oldest open invoice is older than `OVERDUE_DEBT_DAYS`, biggest balance first. */
async function overdueDebts(db: Db, today: string): Promise<TodayCandidate[]> {
  const report = await getDebtorsReport(db, { today, sort: "balance" });
  return report.rows
    .filter((row) => row.oldestOpenDays !== null && row.oldestOpenDays > OVERDUE_DEBT_DAYS)
    .slice(0, CANDIDATES_PER_KIND)
    .map((row) => ({
      kind: "overdue_debt",
      key: `overdue_debt:${row.customerId}`,
      amount: row.balance,
      customerId: row.customerId,
      legalName: row.legalName,
      phone: row.phone,
      balance: row.balance,
      oldestOpenDate: row.oldestOpenDate!,
      oldestOpenDays: row.oldestOpenDays!,
      lastPaymentDate: row.lastPaymentDate,
    }));
}

/**
 * Issued quotes between `STALE_QUOTE_MIN_DAYS` and `STALE_QUOTE_MAX_DAYS` old with no document
 * made from them (any status but voided: a draft invoice from it means someone is on it).
 */
async function staleQuotes(db: Db, today: string): Promise<TodayCandidate[]> {
  const from = addDaysToIsoDate(today, -STALE_QUOTE_MAX_DAYS);
  const to = addDaysToIsoDate(today, -STALE_QUOTE_MIN_DAYS);
  const rows = await rowsOf<{
    id: number;
    date: string;
    total: string;
    letter: DocumentLetter;
    point_of_sale: number;
    number: number | null;
    customer_id: number;
    legal_name: string;
    phone: string | null;
  }>(
    db,
    sql`select q.id, to_char(q.date, 'YYYY-MM-DD') as date, q.total::text as total, q.letter,
        q.point_of_sale, q.number, c.id as customer_id, c.legal_name, c.phone
      from documents q join customers c on c.id = q.customer_id
      where q.type = 'quote' and q.status = 'issued'
        and q.date >= ${from}::date and q.date <= ${to}::date
        and not exists (select 1 from documents d where d.origin_id = q.id and d.status <> 'voided')
      order by q.total desc, q.id
      limit ${CANDIDATES_PER_KIND}`,
  );
  return rows.map((row) => ({
    kind: "stale_quote",
    key: `stale_quote:${row.id}`,
    amount: row.total,
    customerId: Number(row.customer_id),
    legalName: row.legal_name,
    phone: row.phone,
    documentId: Number(row.id),
    label: documentLabel({
      type: "quote",
      letter: row.letter,
      pointOfSale: Number(row.point_of_sale),
      number: row.number === null ? null : Number(row.number),
    }),
    date: row.date,
    days: isoDateDiffInDays(row.date, today),
  }));
}

/** Articles whose stock does not cover what we owe in stockpiles (biggest shortage first). */
async function stockpileShortages(db: Db): Promise<TodayCandidate[]> {
  const rows = await listPendingByArticle(db);
  return rows
    .filter((row) => toDecimal(row.shortage).greaterThan(0))
    .slice(0, CANDIDATES_PER_KIND)
    .map((row) => ({
      kind: "stockpile_shortage",
      key: `stockpile_shortage:${row.articleId}`,
      amount: null,
      articleId: row.articleId,
      code: row.code,
      description: row.description,
      unitCode: row.unitCode,
      pending: row.pending,
      stock: row.stock,
      shortage: row.shortage,
      customers: row.customers,
    }));
}

/**
 * Customers we owe goods to whose last stockpile movement is `IDLE_STOCKPILE_DAYS` old or more,
 * oldest first. A movement dates by its document (the movements of a seeded or imported
 * history are all written the same day); one without document, by when it was written.
 * Valued at today's list price, like the stockpile list (T17).
 */
async function idleStockpiles(db: Db, today: string): Promise<TodayCandidate[]> {
  const limit = addDaysToIsoDate(today, -IDLE_STOCKPILE_DAYS);
  const rows = await rowsOf<{
    customer_id: number;
    legal_name: string;
    phone: string | null;
    price_list_id: number | null;
    pending_articles: number;
    last_date: string;
  }>(
    db,
    sql`with owed as (
        select customer_id, count(*)::int as pending_articles
        from pending_stockpile where quantity > 0 group by customer_id
      ), last_movement as (
        select m.customer_id,
          max(coalesce(d.date, (m.created_at at time zone ${BUSINESS_TIME_ZONE})::date)) as last_date
        from stockpile_movements m left join documents d on d.id = m.document_id
        group by m.customer_id
      )
      select c.id as customer_id, c.legal_name, c.phone, c.price_list_id, o.pending_articles,
        to_char(l.last_date, 'YYYY-MM-DD') as last_date
      from owed o
      join customers c on c.id = o.customer_id
      join last_movement l on l.customer_id = o.customer_id
      where l.last_date <= ${limit}::date
      order by l.last_date, c.id
      limit ${CANDIDATES_PER_KIND}`,
  );
  const valuations = await valueAtTodaysPrice(
    db,
    rows.map((row) => ({
      customerId: Number(row.customer_id),
      priceListId: row.price_list_id === null ? null : Number(row.price_list_id),
    })),
  );
  return rows.map((row) => {
    const customerId = Number(row.customer_id);
    return {
      kind: "idle_stockpile",
      key: `idle_stockpile:${customerId}`,
      amount: valuations.get(customerId)?.valuation ?? "0.00",
      customerId,
      legalName: row.legal_name,
      phone: row.phone,
      pendingArticles: Number(row.pending_articles),
      lastMovementDate: row.last_date,
      days: isoDateDiffInDays(row.last_date, today),
    };
  });
}

/**
 * Active customers with at least `COOLING_MIN_INVOICES` authorized invoices in the
 * `COOLING_LOOKBACK_DAYS` before the last `COOLING_QUIET_DAYS`, and none since. Biggest buyers
 * first (total of those invoices); the amount at stake is their average ticket.
 */
async function coolingCustomers(db: Db, today: string): Promise<TodayCandidate[]> {
  const quietFrom = addDaysToIsoDate(today, -COOLING_QUIET_DAYS);
  const lookbackFrom = addDaysToIsoDate(today, -(COOLING_QUIET_DAYS + COOLING_LOOKBACK_DAYS));
  const inWindow = sql`d.date < ${quietFrom}::date`;
  const rows = await rowsOf<{
    customer_id: number;
    legal_name: string;
    phone: string | null;
    invoices: number;
    total: string;
    last_date: string;
  }>(
    db,
    sql`select c.id as customer_id, c.legal_name, c.phone,
        (count(*) filter (where ${inWindow}))::int as invoices,
        coalesce(sum(d.total) filter (where ${inWindow}), 0)::numeric(18, 2)::text as total,
        to_char(max(d.date), 'YYYY-MM-DD') as last_date
      from documents d join customers c on c.id = d.customer_id
      where d.type = 'invoice' and d.status = 'authorized' and c.active
        and d.date >= ${lookbackFrom}::date
      group by c.id, c.legal_name, c.phone
      having count(*) filter (where d.date >= ${quietFrom}::date) = 0
        and count(*) filter (where ${inWindow}) >= ${COOLING_MIN_INVOICES}
      order by sum(d.total) filter (where ${inWindow}) desc, c.id
      limit ${CANDIDATES_PER_KIND}`,
  );
  return rows.map((row) => {
    const customerId = Number(row.customer_id);
    return {
      kind: "cooling_customer",
      key: `cooling_customer:${customerId}`,
      // What is at stake is the next purchase, not everything they bought: the average ticket.
      amount: averageOf(row.total, Number(row.invoices)),
      customerId,
      legalName: row.legal_name,
      phone: row.phone,
      invoiceCount: Number(row.invoices),
      purchasesTotal: row.total,
      lastInvoiceDate: row.last_date,
      days: isoDateDiffInDays(row.last_date, today),
    };
  });
}
