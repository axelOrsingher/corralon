import { and, ilike, isNull, sql, type SQL } from "drizzle-orm";

import { isGenericCustomer } from "@/domain/customer";
import { businessDate, isoDateDiffInDays } from "@/domain/dates";
import { isQuoteExpired, quoteValidUntil } from "@/domain/document-pdf";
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
  compareShortages,
} from "@/domain/today-inbox";
import type { DocumentLetter } from "@/domain/types";
import { customers } from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { creditedSql, documentLabel } from "./documents";
import { getDebtorsReport } from "./reports";
import { lastStockpileActivityDate, listPendingByArticle, valueAtTodaysPrice } from "./stockpiles";

// The "Hoy" inbox (DECISIONES 94), read-only. Every proposal comes from a fixed rule over the
// data (thresholds in src/domain/today-inbox.ts), reusing the existing definitions where they
// exist: debts from `getDebtorsReport` (T16 / T20), shortages from `listPendingByArticle` (T17),
// the last stockpile activity from `lastStockpileActivityDate` (the stockpile list's "Último
// movimiento"), credited invoices from `creditedSql`. The generic "Consumidor Final" is never a
// proposal: it is nobody to call. No AI, nothing stored: the dismissals live in the browser for
// the day. The selection (limits, order) runs on the page, after removing the dismissed ones.

/** Candidates of each kind read from the database; the inbox shows at most 3 of a kind. */
const CANDIDATES_PER_KIND = 10;

/** The candidates of one rule, capped at `CANDIDATES_PER_KIND`; `truncated` when there were more. */
interface RuleResult {
  candidates: TodayCandidate[];
  truncated: boolean;
}

function capped<T>(rows: readonly T[]): { rows: T[]; truncated: boolean } {
  return { rows: rows.slice(0, CANDIDATES_PER_KIND), truncated: rows.length > CANDIDATES_PER_KIND };
}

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
        /** Last day its prices hold (`quoteValidUntil`). */
        validUntil: string;
        /** Past `validUntil`: the follow-up offers today's prices, not the old total. */
        expired: boolean;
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
        /**
         * Authorized invoices in the lookback window not fully cancelled by credit notes, and
         * their total net of those credit notes.
         */
        invoiceCount: number;
        purchasesTotal: string;
        lastInvoiceDate: string;
        days: number;
      });

export interface TodayInbox {
  today: string;
  /** Unsorted: `selectInboxEntries` decides what is shown. At most 10 of each kind. */
  candidates: TodayCandidate[];
  /**
   * Some rule found more than the candidates it returned: the "quedan N más" count would fall
   * short, so the page says there are more without a number.
   */
  truncated: boolean;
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
  const generic = await genericCustomerIds(db);
  const groups = await Promise.all([
    pendingCae(db),
    overdueDebts(db, today, generic),
    staleQuotes(db, today, generic),
    stockpileShortages(db),
    idleStockpiles(db, today, generic),
    coolingCustomers(db, today, generic),
  ]);
  return {
    today,
    candidates: groups.flatMap((group) => group.candidates),
    truncated: groups.some((group) => group.truncated),
  };
}

/**
 * Ids of the generic "Consumidor Final" (`isGenericCustomer`: that name and no document; there
 * should be one, an import could leave more). Pre-filtered by name in SQL, decided in TS.
 */
async function genericCustomerIds(db: Db): Promise<number[]> {
  const rows = await db
    .select({ id: customers.id, legalName: customers.legalName, docNumber: customers.docNumber })
    .from(customers)
    .where(and(isNull(customers.docNumber), ilike(customers.legalName, "%consumidor%final%")));
  return rows.filter(isGenericCustomer).map((row) => row.id);
}

/** `column` is not one of `ids` (always true for none). */
function notAmong(column: SQL, ids: readonly number[]): SQL {
  if (ids.length === 0) return sql`true`;
  return sql`${column} not in (${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )})`;
}

async function pendingCae(db: Db): Promise<RuleResult> {
  const [row] = await rowsOf<{ count: number; total: string }>(
    db,
    sql`select count(*)::int as count,
        coalesce(sum(case when type = 'credit_note' then -total else total end), 0)::numeric(18, 2)::text as total
      from documents where type in ('invoice', 'credit_note') and status = 'pending_cae'`,
  );
  const count = Number(row?.count ?? 0);
  if (count === 0) return { candidates: [], truncated: false };
  return {
    candidates: [{ kind: "pending_cae", key: "pending_cae", amount: row?.total ?? "0.00", count }],
    truncated: false,
  };
}

/**
 * Customers whose oldest open invoice is older than `OVERDUE_DEBT_DAYS`, biggest balance first.
 * Debt without invoice (an opening balance, DECISIONES 86) has no age and never triggers it.
 */
async function overdueDebts(db: Db, today: string, generic: readonly number[]): Promise<RuleResult> {
  const report = await getDebtorsReport(db, { today, sort: "balance" });
  const { rows, truncated } = capped(
    report.rows.filter(
      (row) =>
        row.oldestOpenDays !== null && row.oldestOpenDays > OVERDUE_DEBT_DAYS && !generic.includes(row.customerId),
    ),
  );
  const candidates: TodayCandidate[] = rows.map((row) => ({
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
  return { candidates, truncated };
}

/**
 * Issued quotes between `STALE_QUOTE_MIN_DAYS` and `STALE_QUOTE_MAX_DAYS` old with no document
 * made from them (any status but voided: a draft invoice from it means someone is on it). Past
 * its validity (`isQuoteExpired`) it is still followed up, flagged `expired`.
 */
async function staleQuotes(db: Db, today: string, generic: readonly number[]): Promise<RuleResult> {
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
        and ${notAmong(sql`c.id`, generic)}
        and not exists (select 1 from documents d where d.origin_id = q.id and d.status <> 'voided')
      order by q.total desc, q.id
      limit ${CANDIDATES_PER_KIND + 1}`,
  );
  const { rows: kept, truncated } = capped(rows);
  const candidates: TodayCandidate[] = kept.map((row) => ({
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
    validUntil: quoteValidUntil(row.date),
    expired: isQuoteExpired(row.date, today),
  }));
  return { candidates, truncated };
}

/**
 * Articles whose stock does not cover what we owe in stockpiles, in `compareShortages` order
 * (share not covered, then customers affected): the units differ, raw quantities do not compare.
 */
async function stockpileShortages(db: Db): Promise<RuleResult> {
  const all = await listPendingByArticle(db);
  const { rows, truncated } = capped(
    all.filter((row) => toDecimal(row.shortage).greaterThan(0)).sort(compareShortages),
  );
  const candidates: TodayCandidate[] = rows.map((row) => ({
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
  return { candidates, truncated };
}

/**
 * Customers we owe goods to whose last stockpile activity (`lastStockpileActivityDate`, the same
 * "Último movimiento" of the stockpile list) is `IDLE_STOCKPILE_DAYS` old or more, oldest first.
 * Valued at today's list price, like the stockpile list (T17).
 */
async function idleStockpiles(db: Db, today: string, generic: readonly number[]): Promise<RuleResult> {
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
      ), activity as (
        select o.customer_id, o.pending_articles,
          ${lastStockpileActivityDate(sql`o.customer_id`)} as last_date
        from owed o
      )
      select c.id as customer_id, c.legal_name, c.phone, c.price_list_id, a.pending_articles,
        a.last_date
      from activity a
      join customers c on c.id = a.customer_id
      where a.last_date::date <= ${limit}::date and ${notAmong(sql`c.id`, generic)}
      order by a.last_date, c.id
      limit ${CANDIDATES_PER_KIND + 1}`,
  );
  const { rows: kept, truncated } = capped(rows);
  const valuations = await valueAtTodaysPrice(
    db,
    kept.map((row) => ({
      customerId: Number(row.customer_id),
      priceListId: row.price_list_id === null ? null : Number(row.price_list_id),
    })),
  );
  const candidates: TodayCandidate[] = kept.map((row) => {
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
  return { candidates, truncated };
}

/**
 * Active customers with at least `COOLING_MIN_INVOICES` purchases in the `COOLING_LOOKBACK_DAYS`
 * before the last `COOLING_QUIET_DAYS`, and no activity since. A purchase is an authorized
 * invoice not fully cancelled by authorized credit notes (`creditedSql`), counted net of them.
 * Activity is ANY document of the customer in the quiet window that is not a draft and not
 * voided (invoice also pending CAE, delivery note, stockpile delivery, quote, receipt, credit
 * note): they still come in. Biggest buyers first; the amount at stake is their average ticket.
 */
async function coolingCustomers(db: Db, today: string, generic: readonly number[]): Promise<RuleResult> {
  const quietFrom = addDaysToIsoDate(today, -COOLING_QUIET_DAYS);
  const lookbackFrom = addDaysToIsoDate(today, -(COOLING_QUIET_DAYS + COOLING_LOOKBACK_DAYS));
  const rows = await rowsOf<{
    customer_id: number;
    legal_name: string;
    phone: string | null;
    invoices: number;
    total: string;
    last_date: string;
  }>(
    db,
    // `creditedSql` reads the outer row as "documents": no alias in the first CTE.
    sql`with purchases as (
        select documents.customer_id, documents.date,
          documents.total - ${creditedSql}::numeric as net
        from documents
        where documents.type = 'invoice' and documents.status = 'authorized'
          and documents.date >= ${lookbackFrom}::date and documents.date < ${quietFrom}::date
      ), bought as (
        select customer_id, count(*)::int as invoices, sum(net) as total, max(date) as last_date
        from purchases where net > 0
        group by customer_id
      )
      select c.id as customer_id, c.legal_name, c.phone, b.invoices,
        b.total::numeric(18, 2)::text as total, to_char(b.last_date, 'YYYY-MM-DD') as last_date
      from bought b join customers c on c.id = b.customer_id
      where c.active and b.invoices >= ${COOLING_MIN_INVOICES}
        and ${notAmong(sql`c.id`, generic)}
        and not exists (
          select 1 from documents a
          where a.customer_id = c.id and a.status not in ('draft', 'voided')
            and a.date >= ${quietFrom}::date
        )
      order by b.total desc, c.id
      limit ${CANDIDATES_PER_KIND + 1}`,
  );
  const { rows: kept, truncated } = capped(rows);
  const candidates: TodayCandidate[] = kept.map((row) => {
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
  return { candidates, truncated };
}
