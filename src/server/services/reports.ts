import { and, asc, eq, gt, gte, inArray, ne, sql, type SQL } from "drizzle-orm";

import { businessDate, isoDateDiffInDays } from "@/domain/dates";
import { type Decimal, ZERO, toDecimal, toMoneyString } from "@/domain/money";
import { type AccountPosition, accountPosition, openAmount } from "@/domain/payments";
import {
  AGING_BUCKETS,
  type AgingBucket,
  agingBucket,
  averageOf,
  eachDay,
  percentChange,
  positiveShare,
  positiveShareBase,
  previousPeriod,
  shareOf,
} from "@/domain/reports";
import type { DocumentLetter, PaymentMethod, PaymentTerm } from "@/domain/types";
import {
  accountBalances,
  articles,
  customers,
  documents,
  payments,
  units,
  users,
} from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { categoryWithDescendantIds, listCategories } from "./catalog";
import {
  appliedToInvoiceSql,
  creditedSql,
  openInvoiceAmounts,
  openTotalsByCustomer,
} from "./documents";
import { foldedContains, searchTerms } from "./search";
import { listCustomersWithStockpile } from "./stockpiles";

// Admin reports (T20), read-only. Definitions (docs/DECISIONES.md, T20 entry):
// - "Ventas" = AUTHORIZED invoices minus AUTHORIZED credit notes, by document date (business
//   date), net of VAT; VAT and total shown too. pending_cae, draft, voided and rejected
//   documents never count (pending_cae is reported apart). Stockpile invoices are sales when
//   invoiced (`is_stockpile` lets the report include, exclude or isolate them).
// - Units sold per article = invoice item quantities minus credit note item quantities.
// - Sales sums run in SQL on numeric; JS only divides (shares, averages) and adds a few
//   already-summed rows (top-N remainder), always with decimal.js. The aging buckets add the
//   per-invoice open amounts (T16 definition) with decimal.js (see `debtorAging`).
// - Debtors: balance from the movements, the split (open invoices / customer credit /
//   undocumented debt) from the T16 definitions (`openTotalsByCustomer`, `accountPosition`) and
//   the aging of the OPEN amount of each authorized invoice by its date.

/** Rows of a raw query (node-postgres and PGlite both return `{ rows }`). */
async function rowsOf<T>(db: Db, query: SQL): Promise<T[]> {
  const result = (await db.execute(query)) as unknown as { rows: T[] };
  return result.rows;
}

// ---------------------------------------------------------------------------------------------
// Sales: filters and the base sets.
// ---------------------------------------------------------------------------------------------

export type StockpileFilter = "include" | "exclude" | "only";

export interface SalesFilters {
  /** `YYYY-MM-DD`, both included (document date, business date in Argentina). */
  from: string;
  to: string;
  customerId?: number | null;
  /** The category and its subcategories (current category of the article). */
  categoryId?: number | null;
  /** Current supplier of the article. */
  supplierId?: number | null;
  /** User who created the document (the seller; a credit note counts for whoever issued it). */
  userId?: number | null;
  /** Default `include`. */
  stockpile?: StockpileFilter;
  letter?: Extract<DocumentLetter, "A" | "B"> | null;
}

/** True when the filters select items (category, supplier): amounts come from the items then. */
export function hasItemFilters(filters: SalesFilters): boolean {
  return (filters.categoryId ?? null) !== null || (filters.supplierId ?? null) !== null;
}

/** Conditions on the document header (alias `d`) shared by sales and pending CAE. */
function headerConditions(filters: SalesFilters): SQL {
  const parts: SQL[] = [
    sql`d.date >= ${filters.from}::date`,
    sql`d.date <= ${filters.to}::date`,
  ];
  if (filters.customerId != null) parts.push(sql`d.customer_id = ${filters.customerId}`);
  if (filters.userId != null) parts.push(sql`d.user_id = ${filters.userId}`);
  if (filters.letter != null) parts.push(sql`d.letter = ${filters.letter}`);
  if (filters.stockpile === "exclude") parts.push(sql`not d.is_stockpile`);
  if (filters.stockpile === "only") parts.push(sql`d.is_stockpile`);
  return sql.join(parts, sql` and `);
}

/**
 * Authorized invoices and credit notes of the period with the header filters: one row per
 * document with `sign` (+1 invoice, −1 credit note) and the payment term (a credit note takes
 * its invoice's).
 */
function headerDocsSql(filters: SalesFilters): SQL {
  return sql`
    select d.id, d.date, d.customer_id, d.user_id, d.type, d.letter, d.is_stockpile,
      coalesce(d.payment_term, o.payment_term) as payment_term,
      (case when d.type = 'credit_note' then -1 else 1 end) as sign,
      d.net_amount, d.vat_amount, d.total
    from documents d
    left join documents o on o.id = d.origin_id
    where d.type in ('invoice', 'credit_note') and d.status = 'authorized'
      and ${headerConditions(filters)}`;
}

/** Item filters on `articles` (unaliased) for the items set. */
async function itemConditions(db: Db, filters: SalesFilters): Promise<SQL> {
  const parts: SQL[] = [sql`true`];
  if (filters.categoryId != null) {
    const ids = await categoryWithDescendantIds(db, filters.categoryId);
    parts.push(sql`${articles.categoryId} in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`);
  }
  if (filters.supplierId != null) parts.push(sql`${articles.supplierId} = ${filters.supplierId}`);
  return sql.join(parts, sql` and `);
}

interface SalesSets {
  /** One row per counted document: header columns + `sign`, `net_amount`, `vat_amount`, `total`. */
  docs: SQL;
  /** One row per counted item: the document's columns + article, unit, quantity, subtotal. */
  items: SQL;
}

/**
 * The two base sets of every sales query. Without item filters a document counts with its
 * header amounts (what was authorized). With them only the matching items count, and the VAT
 * is recomputed the way a document computes it (DECISIONES 29): per rate, round(base × rate);
 * with every item matching that is exactly the header.
 */
async function salesSets(db: Db, filters: SalesFilters): Promise<SalesSets> {
  const header = headerDocsSql(filters);
  const items = sql`
    select h.id, h.date, h.customer_id, h.user_id, h.type, h.letter, h.is_stockpile,
      h.payment_term, h.sign,
      di.article_id, di.unit_id, di.quantity, di.subtotal, di.vat_rate,
      ${articles.categoryId} as category_id
    from (${header}) h
    join document_items di on di.document_id = h.id
    join ${articles} on ${articles.id} = di.article_id
    where ${await itemConditions(db, filters)}`;
  if (!hasItemFilters(filters)) return { docs: header, items };
  const docs = sql`
    select id, date, customer_id, user_id, type, letter, is_stockpile, payment_term, sign,
      sum(base) as net_amount, sum(vat) as vat_amount, sum(base) + sum(vat) as total
    from (
      select id, date, customer_id, user_id, type, letter, is_stockpile, payment_term, sign,
        sum(subtotal) as base, round(sum(subtotal) * vat_rate / 100, 2) as vat
      from (${items}) i
      group by id, date, customer_id, user_id, type, letter, is_stockpile, payment_term, sign, vat_rate
    ) r
    group by id, date, customer_id, user_id, type, letter, is_stockpile, payment_term, sign`;
  return { docs, items };
}

/** Signed sums of a set of documents (alias-free columns of `sales_docs`). */
const SIGNED_TOTALS = sql`
  coalesce(sum(sign * net_amount), 0)::numeric(18, 2)::text as net,
  coalesce(sum(sign * vat_amount), 0)::numeric(18, 2)::text as vat,
  coalesce(sum(sign * total), 0)::numeric(18, 2)::text as total,
  (count(*) filter (where type = 'invoice'))::int as invoice_count,
  (count(*) filter (where type = 'credit_note'))::int as credit_note_count`;

interface SignedTotalsRow {
  net: string;
  vat: string;
  total: string;
  invoice_count: number;
  credit_note_count: number;
}

// ---------------------------------------------------------------------------------------------
// KPIs and comparison.
// ---------------------------------------------------------------------------------------------

export interface SalesKpis {
  /** Invoices − credit notes, net of VAT. */
  net: string;
  vat: string;
  total: string;
  invoiceCount: number;
  /** Net of the invoices alone (before credit notes). */
  invoicedNet: string;
  creditNoteCount: number;
  /** Net of the credit notes, positive. */
  creditedNet: string;
  creditedTotal: string;
  /** invoicedNet / invoiceCount ("0.00" without invoices). */
  averageTicket: string;
}

export async function getSalesKpis(db: Db, filters: SalesFilters): Promise<SalesKpis> {
  const { docs } = await salesSets(db, filters);
  const [row] = await rowsOf<
    SignedTotalsRow & { invoiced_net: string; credited_net: string; credited_total: string }
  >(
    db,
    sql`with sales_docs as (${docs})
      select ${SIGNED_TOTALS},
        coalesce(sum(net_amount) filter (where type = 'invoice'), 0)::numeric(18, 2)::text as invoiced_net,
        coalesce(sum(net_amount) filter (where type = 'credit_note'), 0)::numeric(18, 2)::text as credited_net,
        coalesce(sum(total) filter (where type = 'credit_note'), 0)::numeric(18, 2)::text as credited_total
      from sales_docs`,
  );
  const invoiceCount = Number(row?.invoice_count ?? 0);
  const invoicedNet = row?.invoiced_net ?? "0.00";
  return {
    net: row?.net ?? "0.00",
    vat: row?.vat ?? "0.00",
    total: row?.total ?? "0.00",
    invoiceCount,
    invoicedNet,
    creditNoteCount: Number(row?.credit_note_count ?? 0),
    creditedNet: row?.credited_net ?? "0.00",
    creditedTotal: row?.credited_total ?? "0.00",
    averageTicket: averageOf(invoicedNet, invoiceCount),
  };
}

export interface SalesComparison {
  current: SalesKpis;
  previous: SalesKpis;
  previousPeriod: { from: string; to: string };
  /** % change vs the previous period; null when the previous value is 0. */
  change: {
    net: string | null;
    total: string | null;
    invoiceCount: string | null;
    averageTicket: string | null;
    creditedNet: string | null;
  };
}

/** KPIs of the period and of the period of equal length right before it, same filters. */
export async function getSalesComparison(db: Db, filters: SalesFilters): Promise<SalesComparison> {
  const before = previousPeriod(filters);
  const [current, previous] = await Promise.all([
    getSalesKpis(db, filters),
    getSalesKpis(db, { ...filters, ...before }),
  ]);
  return {
    current,
    previous,
    previousPeriod: before,
    change: {
      net: percentChange(current.net, previous.net),
      total: percentChange(current.total, previous.total),
      invoiceCount: percentChange(String(current.invoiceCount), String(previous.invoiceCount)),
      averageTicket: percentChange(current.averageTicket, previous.averageTicket),
      creditedNet: percentChange(current.creditedNet, previous.creditedNet),
    },
  };
}

export interface PendingAuthorizationTotals {
  count: number;
  /** Sum of the totals (with VAT) of the pending invoices minus pending credit notes. */
  total: string;
}

/**
 * Invoices and credit notes of the period still waiting for their CAE (they do not count as
 * sales), with the header filters. Item filters are not applied: it is a warning, not a total.
 */
export async function getPendingAuthorizationTotals(
  db: Db,
  filters: SalesFilters,
): Promise<PendingAuthorizationTotals> {
  const [row] = await rowsOf<{ count: number; total: string }>(
    db,
    sql`select count(*)::int as count,
        coalesce(sum(case when d.type = 'credit_note' then -d.total else d.total end), 0)::numeric(18, 2)::text as total
      from documents d
      where d.type in ('invoice', 'credit_note') and d.status = 'pending_cae'
        and ${headerConditions(filters)}`,
  );
  return { count: Number(row?.count ?? 0), total: row?.total ?? "0.00" };
}

// ---------------------------------------------------------------------------------------------
// Breakdowns.
// ---------------------------------------------------------------------------------------------

export interface SalesByDayRow {
  date: string;
  net: string;
  vat: string;
  total: string;
  invoiceCount: number;
  creditNoteCount: number;
}

/** Every day of the period (zeros included), oldest first. */
export async function getSalesByDay(db: Db, filters: SalesFilters): Promise<SalesByDayRow[]> {
  const { docs } = await salesSets(db, filters);
  const rows = await rowsOf<SignedTotalsRow & { date: string }>(
    db,
    sql`with sales_docs as (${docs})
      select to_char(date, 'YYYY-MM-DD') as date, ${SIGNED_TOTALS}
      from sales_docs group by date order by date`,
  );
  const byDate = new Map(rows.map((row) => [row.date, row]));
  return eachDay(filters.from, filters.to).map((date) => {
    const row = byDate.get(date);
    return {
      date,
      net: row?.net ?? "0.00",
      vat: row?.vat ?? "0.00",
      total: row?.total ?? "0.00",
      invoiceCount: Number(row?.invoice_count ?? 0),
      creditNoteCount: Number(row?.credit_note_count ?? 0),
    };
  });
}

export interface SalesByArticleRow {
  articleId: number;
  code: string;
  description: string;
  unit: string;
  /** Invoiced − credited quantity. */
  quantity: string;
  net: string;
  /** % of the net of every item of the report; null when it is 0. */
  share: string | null;
}

export interface SalesByArticlePage {
  rows: SalesByArticleRow[];
  /** Articles (rows) matching the search. */
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  /** Net of every item of the report (the base of `share`), search not applied. */
  itemsNet: string;
}

export const SALES_ARTICLES_PAGE_SIZE = 50;
const MAX_ROWS = 100_000;

export interface SalesByArticleOptions {
  /** Every word in the code or the description (current article data). */
  search?: string;
  /** 1-based. */
  page?: number;
  /** Default `SALES_ARTICLES_PAGE_SIZE`; `null` = every row (CSV). */
  pageSize?: number | null;
}

/**
 * Per article and unit: quantity and net (invoices − credit notes), biggest net first.
 * Code, description (current article data) and unit name.
 */
export async function getSalesByArticle(
  db: Db,
  filters: SalesFilters,
  options: SalesByArticleOptions = {},
): Promise<SalesByArticlePage> {
  const { items } = await salesSets(db, filters);
  const terms = searchTerms(options.search ?? "");
  const search =
    terms.length === 0
      ? sql`true`
      : sql.join(
          terms.map(
            (term) => sql`(${foldedContains(articles.code, term)} or ${foldedContains(articles.description, term)})`,
          ),
          sql` and `,
        );
  const grouped = sql`
    select i.article_id, i.unit_id,
      sum(i.sign * i.quantity) as quantity, sum(i.sign * i.subtotal) as net
    from sales_items i group by i.article_id, i.unit_id`;
  const [counts] = await rowsOf<{ items_net: string; matching: number }>(
    db,
    sql`with sales_items as (${items}), grouped as (${grouped})
      select coalesce((select sum(net) from grouped), 0)::numeric(18, 2)::text as items_net,
        (select count(*) from grouped g join ${articles} on ${articles.id} = g.article_id where ${search})::int as matching`,
  );
  const total = Number(counts?.matching ?? 0);
  const itemsNet = counts?.items_net ?? "0.00";
  const pageSize =
    options.pageSize === null
      ? MAX_ROWS
      : Math.min(Math.max(Math.trunc(options.pageSize ?? SALES_ARTICLES_PAGE_SIZE) || 1, 1), 500);
  const pageCount = Math.max(Math.ceil(total / pageSize), 1);
  const page = Math.min(Math.max(Math.trunc(options.page ?? 1) || 1, 1), pageCount);
  const rows = await rowsOf<{
    article_id: number;
    code: string;
    description: string;
    unit: string;
    quantity: string;
    net: string;
  }>(
    db,
    sql`with sales_items as (${items}), grouped as (${grouped})
      select g.article_id, ${articles.code} as code, ${articles.description} as description,
        ${units.name} as unit,
        g.quantity::numeric(18, 3)::text as quantity, g.net::numeric(18, 2)::text as net
      from grouped g
      join ${articles} on ${articles.id} = g.article_id
      join ${units} on ${units.id} = g.unit_id
      where ${search}
      order by g.net desc, ${articles.code}, g.unit_id
      limit ${pageSize} offset ${(page - 1) * pageSize}`,
  );
  return {
    rows: rows.map((row) => ({
      articleId: Number(row.article_id),
      code: row.code,
      description: row.description,
      unit: row.unit,
      quantity: row.quantity,
      net: row.net,
      share: shareOf(row.net, itemsNet),
    })),
    total,
    page,
    pageSize,
    pageCount,
    itemsNet,
  };
}

export interface SalesByCategoryRow {
  /** Null = articles without category. */
  categoryId: number | null;
  /** "Áridos › Arena"; null without category. */
  label: string | null;
  net: string;
  share: string | null;
}

/** Per category of the article (current), biggest net first. Shares over the items' net. */
export async function getSalesByCategory(db: Db, filters: SalesFilters): Promise<SalesByCategoryRow[]> {
  const { items } = await salesSets(db, filters);
  const rows = await rowsOf<{ category_id: number | null; net: string }>(
    db,
    sql`with sales_items as (${items})
      select category_id, coalesce(sum(sign * subtotal), 0)::numeric(18, 2)::text as net
      from sales_items group by category_id order by sum(sign * subtotal) desc, category_id`,
  );
  const labels = new Map((await listCategories(db)).map((category) => [category.id, category.label]));
  const itemsNet = toMoneyString(rows.reduce((total, row) => total.plus(toDecimal(row.net)), toDecimal("0")));
  return rows.map((row) => {
    const categoryId = row.category_id === null ? null : Number(row.category_id);
    return {
      categoryId,
      label: categoryId === null ? null : (labels.get(categoryId) ?? null),
      net: row.net,
      share: shareOf(row.net, itemsNet),
    };
  });
}

export interface SalesGroupRow {
  net: string;
  vat: string;
  total: string;
  invoiceCount: number;
  creditNoteCount: number;
  share: string | null;
}

export interface SalesByCustomerRow extends SalesGroupRow {
  customerId: number;
  legalName: string;
}

export interface SalesByCustomer {
  rows: SalesByCustomerRow[];
  /** The customers left out by `limit`, summed; null when none was left out. */
  others: (SalesGroupRow & { customers: number }) | null;
  /** Net of the whole report (the base of `share`). */
  totalNet: string;
}

export const SALES_TOP_CUSTOMERS = 20;

/**
 * A row of a breakdown by customer / payment term / user. Its share is over `shareBase`, the
 * sum of the POSITIVE rows: a user who only issued credit notes (negative) has no share and
 * does not push the others over 100 % (T21, `positiveShareBase`).
 */
function groupRow(row: SignedTotalsRow, shareBase: string): SalesGroupRow {
  return {
    net: row.net,
    vat: row.vat,
    total: row.total,
    invoiceCount: Number(row.invoice_count),
    creditNoteCount: Number(row.credit_note_count),
    share: positiveShare(row.net, shareBase),
  };
}

/** Customers by net (biggest first): the top `limit` (null = all) and the rest summed. */
export async function getSalesByCustomer(
  db: Db,
  filters: SalesFilters,
  options: { limit?: number | null } = {},
): Promise<SalesByCustomer> {
  const { docs } = await salesSets(db, filters);
  const rows = await rowsOf<SignedTotalsRow & { customer_id: number; legal_name: string }>(
    db,
    sql`with sales_docs as (${docs})
      select s.customer_id, ${customers.legalName} as legal_name, ${SIGNED_TOTALS}
      from sales_docs s join ${customers} on ${customers.id} = s.customer_id
      group by s.customer_id, ${customers.legalName}
      order by sum(sign * net_amount) desc, ${customers.legalName}, s.customer_id`,
  );
  const totalNet = sumMoney(rows.map((row) => row.net));
  const base = positiveShareBase(rows.map((row) => row.net));
  const limit = options.limit === undefined ? SALES_TOP_CUSTOMERS : options.limit;
  const shown = limit === null ? rows : rows.slice(0, limit);
  const rest = limit === null ? [] : rows.slice(limit);
  return {
    rows: shown.map((row) => ({
      customerId: Number(row.customer_id),
      legalName: row.legal_name,
      ...groupRow(row, base),
    })),
    others:
      rest.length === 0
        ? null
        : {
            customers: rest.length,
            ...groupRow(
              {
                net: sumMoney(rest.map((row) => row.net)),
                vat: sumMoney(rest.map((row) => row.vat)),
                total: sumMoney(rest.map((row) => row.total)),
                invoice_count: rest.reduce((count, row) => count + Number(row.invoice_count), 0),
                credit_note_count: rest.reduce((count, row) => count + Number(row.credit_note_count), 0),
              },
              base,
            ),
          },
    totalNet,
  };
}

/** Adds amounts already summed by SQL (the top-N remainder, shares' base). */
function sumMoney(values: readonly string[]): string {
  return toMoneyString(values.reduce((total, value) => total.plus(toDecimal(value)), toDecimal("0")));
}

export interface SalesByPaymentTermRow extends SalesGroupRow {
  /** Null only for a credit note whose invoice has no term (should not happen). */
  paymentTerm: PaymentTerm | null;
}

/** Cash vs current account (a credit note counts with its invoice's term). */
export async function getSalesByPaymentTerm(db: Db, filters: SalesFilters): Promise<SalesByPaymentTermRow[]> {
  const { docs } = await salesSets(db, filters);
  const rows = await rowsOf<SignedTotalsRow & { payment_term: PaymentTerm | null }>(
    db,
    sql`with sales_docs as (${docs})
      select payment_term, ${SIGNED_TOTALS} from sales_docs
      group by payment_term order by payment_term nulls last`,
  );
  const base = positiveShareBase(rows.map((row) => row.net));
  return rows.map((row) => ({ paymentTerm: row.payment_term, ...groupRow(row, base) }));
}

export interface SalesByUserRow extends SalesGroupRow {
  userId: number;
  name: string;
}

/** By the user who created each document, biggest net first. */
export async function getSalesByUser(db: Db, filters: SalesFilters): Promise<SalesByUserRow[]> {
  const { docs } = await salesSets(db, filters);
  const rows = await rowsOf<SignedTotalsRow & { user_id: number; name: string }>(
    db,
    sql`with sales_docs as (${docs})
      select s.user_id, ${users.name} as name, ${SIGNED_TOTALS}
      from sales_docs s join ${users} on ${users.id} = s.user_id
      group by s.user_id, ${users.name}
      order by sum(sign * net_amount) desc, ${users.name}`,
  );
  const base = positiveShareBase(rows.map((row) => row.net));
  return rows.map((row) => ({ userId: Number(row.user_id), name: row.name, ...groupRow(row, base) }));
}

// ---------------------------------------------------------------------------------------------
// Filter options.
// ---------------------------------------------------------------------------------------------

export interface ReportUserOption {
  id: number;
  name: string;
}

/** Users for the "vendedor" filter, by name. */
export async function listReportUsers(db: Db): Promise<ReportUserOption[]> {
  return db.select({ id: users.id, name: users.name }).from(users).orderBy(asc(users.name), asc(users.id));
}

/** Name of a customer (the filter chip); null when it does not exist. */
export async function getCustomerName(db: Db, customerId: number): Promise<string | null> {
  const [row] = await db
    .select({ legalName: customers.legalName })
    .from(customers)
    .where(eq(customers.id, customerId));
  return row?.legalName ?? null;
}

// ---------------------------------------------------------------------------------------------
// Debtors.
// ---------------------------------------------------------------------------------------------

export type AgingAmounts = Record<AgingBucket, string>;

export interface DebtorRow {
  customerId: number;
  legalName: string;
  phone: string | null;
  /** `account_balances` (sum of the movements). > 0. */
  balance: string;
  /** Facturas impagas: Σ open amounts of the authorized invoices (`openTotalsByCustomer`). */
  openTotal: string;
  /** Saldo a favor (`accountPosition`). */
  customerCredit: string;
  /** Deuda sin comprobante (`accountPosition`). */
  undocumentedDebt: string;
  /** Open amounts by the invoice's age; Σ = `openTotal`. */
  aging: AgingAmounts;
  /** Date and age of the oldest invoice with something open; null without open invoices. */
  oldestOpenDate: string | null;
  oldestOpenDays: number | null;
  /** Date of the last receipt not voided; null when none. */
  lastPaymentDate: string | null;
}

export type DebtorSort = "balance" | "age";

export interface DebtorFilters {
  /** Business date the ages are measured to; default today in Argentina. */
  today?: string;
  /** Only customers whose balance is at least this (canonical decimal). */
  minBalance?: string | null;
  /** Only customers with something open in this bucket. */
  bucket?: AgingBucket | null;
  /** `balance` (biggest first, default) or `age` (oldest open invoice first). */
  sort?: DebtorSort;
}

export interface DebtorTotals {
  customers: number;
  balance: string;
  openTotal: string;
  customerCredit: string;
  undocumentedDebt: string;
  aging: AgingAmounts;
}

export interface DebtorsReport {
  today: string;
  rows: DebtorRow[];
  totals: DebtorTotals;
}

function zeroAging(): AgingAmounts {
  return { d0_30: "0.00", d31_60: "0.00", d61_90: "0.00", d90_plus: "0.00" };
}

/**
 * Customers with balance > 0: balance, its split (T16 definitions), aging of the open invoice
 * amounts (0–30, 31–60, 61–90, +90 days by invoice date), oldest open invoice and last payment.
 * Every read runs in ONE read-only REPEATABLE READ transaction, so balances, open totals,
 * buckets and last payment come from the same snapshot (a receipt saved meanwhile cannot make
 * the buckets disagree with the open total).
 */
export async function getDebtorsReport(db: Db, filters: DebtorFilters = {}): Promise<DebtorsReport> {
  return db.transaction((tx) => debtorsReportIn(tx, filters), {
    isolationLevel: "repeatable read",
    accessMode: "read only",
  });
}

async function debtorsReportIn(db: Db, filters: DebtorFilters): Promise<DebtorsReport> {
  const today = filters.today ?? businessDate();
  const base = await db
    .select({
      customerId: customers.id,
      legalName: customers.legalName,
      phone: customers.phone,
      balance: accountBalances.balance,
    })
    .from(customers)
    .innerJoin(accountBalances, eq(accountBalances.customerId, customers.id))
    .where(
      and(
        gt(accountBalances.balance, "0"),
        filters.minBalance == null ? undefined : gte(accountBalances.balance, filters.minBalance),
      ),
    )
    .orderBy(asc(customers.legalName), asc(customers.id));
  const ids = base.map((row) => row.customerId);

  const openTotals = await openTotalsByCustomer(db, ids);
  const agingByCustomer = await debtorAging(db, ids, today);
  const lastPayments = await lastPaymentDates(db, ids);

  let rows: DebtorRow[] = base.map((row) => {
    const position: AccountPosition = accountPosition({
      balance: row.balance,
      openTotal: openTotals.get(row.customerId) ?? "0.00",
    });
    const aging = agingByCustomer.get(row.customerId);
    return {
      customerId: row.customerId,
      legalName: row.legalName,
      phone: row.phone,
      balance: position.balance,
      openTotal: position.openTotal,
      customerCredit: position.customerCredit,
      undocumentedDebt: position.undocumentedDebt,
      aging: aging?.amounts ?? zeroAging(),
      oldestOpenDate: aging?.oldestDate ?? null,
      oldestOpenDays: aging?.oldestDays ?? null,
      lastPaymentDate: lastPayments.get(row.customerId) ?? null,
    };
  });

  if (filters.bucket != null) {
    const bucket = filters.bucket;
    rows = rows.filter((row) => toDecimal(row.aging[bucket]).greaterThan(0));
  }
  rows.sort((a, b) => {
    if (filters.sort === "age") {
      const ageA = a.oldestOpenDays ?? -1;
      const ageB = b.oldestOpenDays ?? -1;
      if (ageA !== ageB) return ageB - ageA;
    }
    const byBalance = toDecimal(b.balance).comparedTo(toDecimal(a.balance));
    return byBalance !== 0 ? byBalance : a.legalName.localeCompare(b.legalName, "es");
  });

  const totalOf = (pick: (row: DebtorRow) => string) => sumMoney(rows.map(pick));
  const aging = zeroAging();
  for (const bucket of AGING_BUCKETS) aging[bucket] = totalOf((row) => row.aging[bucket]);
  return {
    today,
    rows,
    totals: {
      customers: rows.length,
      balance: totalOf((row) => row.balance),
      openTotal: totalOf((row) => row.openTotal),
      customerCredit: totalOf((row) => row.customerCredit),
      undocumentedDebt: totalOf((row) => row.undocumentedDebt),
      aging,
    },
  };
}

export interface CustomerAging {
  amounts: AgingAmounts;
  oldestDate: string;
  oldestDays: number;
}

/**
 * Aging of one customer's invoices (`date` + `open`, oldest first): the positive open amounts
 * summed by age bucket, and the oldest invoice with something open. Undefined when nothing is open.
 */
function agingFromInvoices(
  invoices: readonly { date: string; open: string }[],
  today: string,
): CustomerAging | undefined {
  const open = invoices.filter((invoice) => toDecimal(invoice.open).greaterThan(0));
  const oldest = open[0];
  if (oldest === undefined) return undefined;
  const sums: Record<AgingBucket, Decimal> = { d0_30: ZERO, d31_60: ZERO, d61_90: ZERO, d90_plus: ZERO };
  for (const invoice of open) {
    const bucket = agingBucket(isoDateDiffInDays(invoice.date, today));
    sums[bucket] = sums[bucket].plus(toDecimal(invoice.open));
  }
  return {
    amounts: {
      d0_30: toMoneyString(sums.d0_30),
      d31_60: toMoneyString(sums.d31_60),
      d61_90: toMoneyString(sums.d61_90),
      d90_plus: toMoneyString(sums.d90_plus),
    },
    oldestDate: oldest.date,
    oldestDays: isoDateDiffInDays(oldest.date, today),
  };
}

/** Customers per aging query: bounds the `in (...)` list; 5 000 debtors = 10 queries. */
const AGING_BATCH_SIZE = 500;

/**
 * Per customer: the open amount of every authorized invoice that still owes something (the T16
 * definition of `openInvoiceAmounts`: total − authorized credit notes − applications of
 * receipts not voided, with the same SQL fragments), summed by age bucket, and the oldest such
 * invoice. Same set as `openTotalsByCustomer` (positive open amounts), so the buckets add up to
 * it (tested). One query per `AGING_BATCH_SIZE` customers, not one per customer.
 */
export async function debtorAging(
  db: Db,
  customerIds: readonly number[],
  today: string,
): Promise<Map<number, CustomerAging>> {
  const result = new Map<number, CustomerAging>();
  for (let start = 0; start < customerIds.length; start += AGING_BATCH_SIZE) {
    const chunk = customerIds.slice(start, start + AGING_BATCH_SIZE);
    const rows = await db
      .select({
        customerId: documents.customerId,
        date: documents.date,
        total: documents.total,
        credited: creditedSql,
        applied: appliedToInvoiceSql,
      })
      .from(documents)
      .where(
        and(
          inArray(documents.customerId, chunk),
          eq(documents.type, "invoice"),
          eq(documents.status, "authorized"),
        ),
      )
      .orderBy(documents.customerId, documents.date, documents.id);
    const byCustomer = new Map<number, { date: string; open: string }[]>();
    for (const row of rows) {
      const list = byCustomer.get(row.customerId) ?? [];
      list.push({ date: row.date, open: openAmount(row) });
      byCustomer.set(row.customerId, list);
    }
    for (const [customerId, invoices] of byCustomer) {
      const aging = agingFromInvoices(invoices, today);
      if (aging !== undefined) result.set(customerId, aging);
    }
  }
  return result;
}

/**
 * The same aging, one `openInvoiceAmounts` call per customer: the reference the batched
 * `debtorAging` is tested against. Not used by the report.
 */
export async function debtorAgingPerCustomer(
  db: Db,
  customerIds: readonly number[],
  today: string,
): Promise<Map<number, CustomerAging>> {
  const result = new Map<number, CustomerAging>();
  for (const customerId of customerIds) {
    const aging = agingFromInvoices(await openInvoiceAmounts(db, customerId), today);
    if (aging !== undefined) result.set(customerId, aging);
  }
  return result;
}

/** Date of the last receipt (not voided) of each customer. */
async function lastPaymentDates(db: Db, customerIds: readonly number[]): Promise<Map<number, string>> {
  const result = new Map<number, string>();
  if (customerIds.length === 0) return result;
  const rows = await db
    .select({
      customerId: documents.customerId,
      date: sql<string>`to_char(max(${documents.date}), 'YYYY-MM-DD')`,
    })
    .from(documents)
    .where(
      and(
        inArray(documents.customerId, [...customerIds]),
        eq(documents.type, "receipt"),
        ne(documents.status, "voided"),
      ),
    )
    .groupBy(documents.customerId);
  for (const row of rows) result.set(row.customerId, row.date);
  return result;
}

// ---------------------------------------------------------------------------------------------
// Today strip of the reports index.
// ---------------------------------------------------------------------------------------------

export interface TodaySnapshot {
  today: string;
  sales: SalesKpis;
  /** Receipts of today not voided (cash sales included), by means of payment. */
  collections: { method: PaymentMethod; amount: string }[];
  collectionsTotal: string;
  /** Every invoice / credit note waiting for its CAE, whatever its date. */
  pendingCae: PendingAuthorizationTotals;
  /** Σ of the positive balances (what customers owe) and how many customers. */
  receivables: { total: string; customers: number };
  /** What we owe in stockpiles valued at today's list price with VAT. */
  stockpiles: { valuation: string; customers: number; unpricedArticles: number };
}

export async function getTodaySnapshot(db: Db, options: { today?: string } = {}): Promise<TodaySnapshot> {
  const today = options.today ?? businessDate();
  const [sales, collections, pendingCae, receivables, stockpiles] = await Promise.all([
    getSalesKpis(db, { from: today, to: today }),
    db
      .select({
        method: payments.method,
        amount: sql<string>`sum(${payments.amount})::numeric(18, 2)::text`,
      })
      .from(payments)
      .innerJoin(documents, eq(documents.id, payments.receiptId))
      .where(and(eq(documents.type, "receipt"), ne(documents.status, "voided"), eq(documents.date, today)))
      .groupBy(payments.method)
      .orderBy(payments.method),
    rowsOf<{ count: number; total: string }>(
      db,
      sql`select count(*)::int as count,
          coalesce(sum(case when type = 'credit_note' then -total else total end), 0)::numeric(18, 2)::text as total
        from documents where type in ('invoice', 'credit_note') and status = 'pending_cae'`,
    ),
    db
      .select({
        total: sql<string>`coalesce(sum(${accountBalances.balance}), 0)::numeric(18, 2)::text`,
        customers: sql<number>`count(*)::int`,
      })
      .from(accountBalances)
      .where(gt(accountBalances.balance, "0")),
    stockpileValuation(db),
  ]);
  return {
    today,
    sales,
    collections,
    collectionsTotal: sumMoney(collections.map((row) => row.amount)),
    pendingCae: { count: Number(pendingCae[0]?.count ?? 0), total: pendingCae[0]?.total ?? "0.00" },
    receivables: {
      total: receivables[0]?.total ?? "0.00",
      customers: Number(receivables[0]?.customers ?? 0),
    },
    stockpiles,
  };
}

/** Sum of `listCustomersWithStockpile({ withValuation })` over every page (T17's valuation). */
async function stockpileValuation(
  db: Db,
): Promise<{ valuation: string; customers: number; unpricedArticles: number }> {
  const valuations: string[] = [];
  let unpricedArticles = 0;
  let customerCount = 0;
  for (let page = 1; ; page += 1) {
    const result = await listCustomersWithStockpile(db, { page, pageSize: 200, withValuation: true });
    for (const row of result.rows) {
      valuations.push(row.valuation ?? "0.00");
      unpricedArticles += row.unpricedArticles;
    }
    customerCount = result.total;
    if (page >= result.pageCount) break;
  }
  return { valuation: sumMoney(valuations), customers: customerCount, unpricedArticles };
}
