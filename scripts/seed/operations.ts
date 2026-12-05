import { asc, eq, sql } from "drizzle-orm";

import { businessDate } from "../../src/domain/dates";
import type { ColumnMapping, ImportKind } from "../../src/domain/import";
import { sum, toDecimal, toMoneyString, toQuantityString } from "../../src/domain/money";
import type { PaymentLineInput } from "../../src/domain/payments";
import { calculateDocumentTotals } from "../../src/domain/totals";
import { createMockAuthorizer, type MockFailure } from "../../src/server/arca/mock";
import type { InvoiceAuthorizer } from "../../src/server/arca/types";
import { withClock } from "../../src/server/clock";
import {
  accountBalances,
  articles,
  currentStock,
  customers,
  documentItems,
  documents,
  pendingStockpile,
  priceHistory,
  stockpileMovements,
  suppliers,
  units,
  users,
} from "../../src/server/db/schema";
import type { Db } from "../../src/server/db/types";
import { createDbMockStore } from "../../src/server/services/arca-mock-store";
import type { Actor } from "../../src/server/services/audit";
import {
  type FiscalDocumentResult,
  createQuote,
  createReceipt,
  customerPosition,
  issueCreditNote,
  issueDeliveryNote,
  issueInvoice,
  issueSale,
  issueStockpileDelivery,
  openInvoiceAmounts,
  voidDeliveryNote,
  voidDocument,
} from "../../src/server/services/documents";
import { applyImport, type ImportRequest, inspectImportFile, previewImport } from "../../src/server/services/imports";
import { applyBulkIncrease, getCurrentPrices, previewBulkIncrease } from "../../src/server/services/pricing";
import { listDeliveredNotInvoiced, listPendingDeliveries } from "../../src/server/services/stock";
import { listPendingByArticle } from "../../src/server/services/stockpiles";

import { GENERIC_FINAL_CONSUMER_NAME } from "./data/customers";
import {
  type ArticlePool,
  BULK_INCREASE,
  CASH_CUSTOMERS,
  HEAVY_POOLS,
  LIGHT_POOLS,
  NOTES,
  OPENING_BALANCES,
  OPENING_STOCK_BY_PREFIX,
  OPENING_STOCK_BY_UNIT,
  OPENING_STOCK_DAYS_AGO,
  type Package,
  PAYER_PROFILES,
  type PayerProfile,
  SHORT_STOCK,
  SMALL_COUNT_CODES,
  STOCKPILES,
  SUPPLIER_LIST_UPDATE,
  TICKET_BIG_SHARE,
  TICKET_GENERIC_SHARE,
  TICKET_POOLS,
  TICKETS_PER_SATURDAY,
  TICKETS_PER_WEEKDAY,
  TRANSFER_BANKS,
  WINDOW_DAYS,
} from "./data/operations";
import { buildCuit } from "./data/tax-id";
import { createRng, type Rng } from "./prng";

/** Fixed seed of the operations: same `now`, same demo. */
const RNG_SEED = 20261201;
const MINUTE_MS = 60_000;
/** Argentina is UTC−3 all year (no daylight saving time). */
const ARGENTINA_OFFSET_MINUTES = 180;

export interface OperationsSeedOptions {
  /** "Today" of the demo. Defaults to the clock. */
  now?: Date;
  /**
   * Authorizer for the normal sends. Default: the ARCA mock with the database store (the same
   * one the app uses), with its clock on the simulated day. The few sends that must fail
   * (pending CAE, rejection) always go through the mock's failure injection.
   */
  authorizer?: InvoiceAuthorizer;
  /**
   * Share (0–1] of the random daily traffic (counter sales, account sales, quotes). The
   * scripted scenario (stockpiles, credit notes, pending CAE, debtors...) is always complete.
   * Tests use less to stay fast. Default 1.
   */
  scale?: number;
}

export interface OperationsSeedSummary {
  /** Documents by "type status" (e.g. "invoice authorized"). */
  documents: Record<string, number>;
  /** Authorized cash invoices that are not stockpiles (counter tickets and cash sales). */
  counterTickets: number;
  /** Business days of the window with documents. */
  businessDays: number;
  /** Σ of the positive balances. */
  receivables: string;
  debtors: number;
  /** Σ of the negative balances, as a positive amount. */
  customerCredit: string;
  customersWithCredit: number;
  articlesWithNegativeStock: number;
  pendingDeliveries: number;
  deliveredNotInvoiced: number;
  /** Customers that ever had a stockpile (any stockpile movement). */
  stockpileCustomers: number;
  /** Of those, the ones with something still to withdraw (in the scenario one customer withdrew everything, so 6 vs 5). */
  stockpileCustomersPending: number;
  stockpileArticlesOwed: number;
  stockpileShortages: number;
  priceChangesInWindow: number;
}

interface CustomerInfo {
  id: number;
  legalName: string;
  vatCondition: string;
  priceListId: number | null;
  docNumber: string | null;
}

interface ArticleInfo {
  id: number;
  code: string;
  unitCode: string;
  vatRate: string;
  supplierId: number;
  supplierCode: string | null;
  cost: string;
}

interface Line {
  articleId: number;
  quantity: string;
}

interface Op {
  minute: number;
  seq: number;
  label: string;
  run: () => Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// Calendar (business dates in Argentina, `YYYY-MM-DD`).
// ---------------------------------------------------------------------------------------------

function addDays(iso: string, days: number): string {
  const [year, month, day] = iso.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function weekday(iso: string): number {
  const [year, month, day] = iso.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** The moment `minute` minutes after midnight of `iso` in Argentina. */
function momentOf(iso: string, minute: number): Date {
  const [year, month, day] = iso.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day) + (minute + ARGENTINA_OFFSET_MINUTES) * MINUTE_MS);
}

const at = (hours: number, minutes = 0) => hours * 60 + minutes;

/**
 * A send that fails on purpose, with the mock's failure injection: `unavailable` (ARCA down:
 * nothing is sent), `flaky` (the send gets no answer) or `rejected`. Reads go to `base` unless
 * ARCA is down.
 */
function failingAuthorizer(base: InvoiceAuthorizer, failure: MockFailure): InvoiceAuthorizer {
  const injected = createMockAuthorizer({ failure });
  const reads = failure.mode === "unavailable" ? injected : base;
  return {
    mode: base.mode,
    getLastAuthorizedNumber: (key) => reads.getLastAuthorizedNumber(key),
    queryVoucher: (key) => reads.queryVoucher(key),
    authorize: (request) => injected.authorize(request),
  };
}

/**
 * Two months of operations of the demo yard, through the real services (T19, DECISIONES 85):
 * opening stock and balances (importer), price changes (importer and bulk increase), quotes,
 * counter and account sales, delivery notes, credit notes, receipts, stockpiles with partial
 * deliveries, a few invoices waiting for their CAE and one rejected by ARCA.
 *
 * Every operation runs inside `withClock` with the simulated moment it happens, so documents,
 * movements and audit rows carry that date. Expects the master data (`seedMasterData`) loaded
 * and no operations yet. Deterministic for a given `now` and `scale`.
 */
export async function seedOperations(
  db: Db,
  options: OperationsSeedOptions = {},
): Promise<OperationsSeedSummary> {
  const now = options.now ?? new Date();
  const today = businessDate(now);
  let clockMs = momentOf(addDays(today, -200), 0).getTime();
  const clock = () => new Date(clockMs);

  return withClock(clock, async () => {
    const authorizer =
      options.authorizer ?? createMockAuthorizer({ store: createDbMockStore(db), now: clock });
    const seeder = new OperationsSeeder(db, authorizer, today, now, options.scale ?? 1, (moment) => {
      // Strictly increasing: two operations never share a moment.
      clockMs = Math.max(moment.getTime(), clockMs + 1000);
    });
    await seeder.load();
    await seeder.run();
    return summarizeOperations(db, today);
  });
}

class OperationsSeeder {
  private readonly rng: Rng = createRng(RNG_SEED);
  private readonly days: string[] = [];
  private readonly dayIndex = new Map<string, number>();
  private readonly ops = new Map<string, Op[]>();
  private seq = 0;
  private readonly nowMinute: number;

  private actors!: { admin: Actor; counter: Actor; warehouse: Actor };
  private customersByName = new Map<string, CustomerInfo>();
  private articlesByCode = new Map<string, ArticleInfo>();
  private articlesById = new Map<number, ArticleInfo>();

  constructor(
    private readonly db: Db,
    private readonly authorizer: InvoiceAuthorizer,
    private readonly today: string,
    now: Date,
    private readonly scale: number,
    private readonly setClock: (moment: Date) => void,
  ) {
    if (!(scale > 0 && scale <= 1)) throw new Error("seedOperations: scale must be in (0, 1].");
    this.nowMinute = Math.floor((now.getTime() - momentOf(today, 0).getTime()) / MINUTE_MS);
    for (let back = WINDOW_DAYS - 1; back >= 0; back -= 1) {
      const date = addDays(today, -back);
      if (weekday(date) === 0) continue;
      this.dayIndex.set(date, this.days.length);
      this.days.push(date);
    }
  }

  // --- Setup ----------------------------------------------------------------------------------

  async load(): Promise<void> {
    const userRows = await this.db.select({ id: users.id, role: users.role }).from(users).orderBy(asc(users.id));
    const byRole = (role: string): Actor => {
      const user = userRows.find((row) => row.role === role);
      if (user === undefined) throw new Error(`Seed: there is no ${role} user.`);
      return { userId: user.id };
    };
    this.actors = { admin: byRole("admin"), counter: byRole("counter"), warehouse: byRole("warehouse") };

    const customerRows = await this.db
      .select({
        id: customers.id,
        legalName: customers.legalName,
        vatCondition: customers.vatCondition,
        priceListId: customers.priceListId,
        docNumber: customers.docNumber,
      })
      .from(customers);
    for (const row of customerRows) this.customersByName.set(row.legalName, row);

    const articleRows = await this.db
      .select({
        id: articles.id,
        code: articles.code,
        unitCode: units.code,
        vatRate: articles.vatRate,
        supplierId: articles.supplierId,
        supplierCode: articles.supplierCode,
        cost: articles.cost,
      })
      .from(articles)
      .innerJoin(units, eq(units.id, articles.unitId))
      .orderBy(asc(articles.id));
    for (const row of articleRows) {
      const info = { ...row, supplierId: row.supplierId! };
      this.articlesByCode.set(row.code, info);
      this.articlesById.set(row.id, info);
    }
  }

  private customer(name: string): CustomerInfo {
    const customer = this.customersByName.get(name);
    if (customer === undefined) throw new Error(`Seed: unknown customer "${name}".`);
    return customer;
  }

  private article(code: string): ArticleInfo {
    const article = this.articlesByCode.get(code);
    if (article === undefined) throw new Error(`Seed: unknown article "${code}".`);
    return article;
  }

  private lines(pkg: Package): Line[] {
    return pkg.map(([code, quantity]) => ({ articleId: this.article(code).id, quantity: String(quantity) }));
  }

  // --- Scheduling -----------------------------------------------------------------------------

  /**
   * The weekday `daysAgo` calendar days before today (scripted events happen at any hour,
   * Saturdays only have a short morning): a Saturday moves to the Friday before, a Sunday to the
   * Monday after (or to the Friday before when that Monday is today).
   */
  private dayAt(daysAgo: number): string {
    const date = addDays(this.today, -daysAgo);
    const day = weekday(date);
    if (day === 6) return addDays(date, -1);
    if (day === 0) return addDays(date, 1) < this.today ? addDays(date, 1) : addDays(date, -2);
    return date;
  }

  /** Queues an operation at a random hour of `date` (a later day of a flow). */
  private scheduleLater(date: string | null, label: string, run: () => Promise<void>): boolean {
    return date !== null && this.schedule(date, this.randomMinute(date), label, run);
  }

  /**
   * `count` weekdays (Monday to Friday) after `date`, or null when that is after today.
   * Follow-ups of scripted flows happen at any hour, so they skip the short Saturdays.
   */
  private later(date: string, count: number): string | null {
    let index = this.dayIndex.get(date);
    if (index === undefined) return null;
    for (let left = count; left > 0; ) {
      index += 1;
      const day = this.days[index];
      if (day === undefined) return null;
      if (weekday(day) !== 6) left -= 1;
    }
    return this.days[index] ?? null;
  }

  /**
   * Queues an operation. Dropped (returns false) when it would happen in the future: after
   * today, or today later than "now".
   */
  private schedule(date: string | null, minute: number, label: string, run: () => Promise<void>): boolean {
    if (date === null || !this.dayIndex.has(date)) return false;
    if (date === this.today && minute > this.nowMinute - 5) return false;
    const list = this.ops.get(date) ?? [];
    list.push({ minute, seq: this.seq++, label, run });
    this.ops.set(date, list);
    return true;
  }

  private randomMinute(date: string): number {
    if (weekday(date) === 6) return this.rng.int(at(8, 30), at(12, 30));
    return this.rng.next() < 0.7 ? this.rng.int(at(8, 0), at(12, 30)) : this.rng.int(at(15, 30), at(19, 0));
  }

  // --- Run --------------------------------------------------------------------------------------

  async run(): Promise<void> {
    await this.openingData();
    this.scheduleScenario();

    for (const date of this.days) {
      this.scheduleDailyTraffic(date);
      const list = this.ops.get(date) ?? [];
      let lastMinute = 0;
      while (list.length > 0) {
        list.sort((a, b) => a.minute - b.minute || a.seq - b.seq);
        const op = list.shift()!;
        const minute = Math.max(op.minute, lastMinute);
        lastMinute = minute;
        this.setClock(momentOf(date, minute));
        try {
          await op.run();
        } catch (error) {
          throw new Error(`Seed operation "${op.label}" on ${date} failed: ${String(error)}`, { cause: error });
        }
      }
    }
  }

  // --- Opening data (importer) ----------------------------------------------------------------

  private async runImport<K extends ImportKind>(
    kind: K,
    fileName: string,
    rows: readonly string[],
    mapping: ColumnMapping<K>,
    importOptions: ImportRequest<K>["options"],
  ): Promise<void> {
    const file = { name: fileName, bytes: new Uint8Array(Buffer.from(`${rows.join("\r\n")}\r\n`, "utf8")) };
    const inspection = await inspectImportFile(kind, file);
    const request: ImportRequest<K> = {
      kind,
      file,
      sheet: { sheetIndex: inspection.sheetIndex, headerRow: inspection.headerRowNumber },
      mapping,
      options: importOptions,
    };
    const preview = await previewImport(this.db, request);
    if (preview.diff.summary.error > 0) throw new Error(`Seed import ${fileName} has rows with errors.`);
    await applyImport(this.db, request, this.actors.admin, { fingerprint: preview.fingerprint, abortOnErrors: true });
  }

  private async openingData(): Promise<void> {
    // Old debts, loaded as opening balances (undocumented debt), oldest first.
    for (const balance of [...OPENING_BALANCES].sort((a, b) => b.daysAgo - a.daysAgo)) {
      this.setClock(momentOf(addDays(this.today, -balance.daysAgo), at(9, 0)));
      const customer = this.customer(balance.customer);
      await this.runImport(
        "opening_account_balances",
        `saldos-iniciales-${balance.daysAgo}.csv`,
        ["CUIT;Saldo", `${customer.docNumber};${balance.amount.replace(".", ",")}`],
        { doc_number: 0, amount: 1 },
        { decimalSeparators: { amount: "," } },
      );
    }

    // Stock count of every article the day before the window.
    this.setClock(momentOf(addDays(this.today, -OPENING_STOCK_DAYS_AGO), at(7, 30)));
    const stockRng = createRng(RNG_SEED + 1);
    const rows = ["Código;Stock"];
    for (const article of this.articlesByCode.values()) {
      rows.push(`${article.code};${this.openingQuantity(article, stockRng)}`);
    }
    await this.runImport("opening_stock", "inventario-inicial.csv", rows, { code: 0, quantity: 1 }, {
      decimalSeparators: { quantity: "," },
    });
  }

  private openingQuantity(article: ArticleInfo, rng: Rng): number {
    const short = SHORT_STOCK[article.code];
    if (short !== undefined) return short;
    const prefix = article.code.slice(0, 3);
    let [min, max, step] = OPENING_STOCK_BY_PREFIX[prefix] ?? OPENING_STOCK_BY_UNIT[article.unitCode] ?? [10, 50, 1];
    if (SMALL_COUNT_CODES.includes(article.code)) [min, max, step] = [5, 25, 1];
    const sold = SOLD_CODES.has(article.code);
    if (sold && OPENING_STOCK_BY_PREFIX[prefix] === undefined) [min, max] = [min * 2, max * 2];
    // What the counter does not sell every day is kept in smaller amounts.
    if (!sold) [min, max] = [Math.ceil(min * 0.4), Math.ceil(max * 0.4)];
    return Math.max(step, Math.round(rng.int(min, max) / step) * step);
  }

  // --- Building blocks ------------------------------------------------------------------------

  private basket(pools: readonly ArticlePool[], size: "small" | "large", count: number): Line[] {
    const lines: Line[] = [];
    const used = new Set<string>();
    for (let attempt = 0; lines.length < count && attempt < count * 5; attempt += 1) {
      const pool = this.rng.pick(pools);
      const code = `${pool.prefix}${String(this.rng.pick(pool.positions)).padStart(3, "0")}`;
      if (used.has(code) || SHORT_STOCK[code] !== undefined) continue;
      used.add(code);
      const [min, max] = pool[size];
      const step = pool.step ?? 1;
      const quantity = Math.max(step, Math.round(this.rng.int(min, max) / step) * step);
      lines.push({ articleId: this.article(code).id, quantity: String(quantity) });
    }
    return lines;
  }

  /** A small counter ticket: one to three lines, mostly one or two. */
  private ticketBasket(): Line[] {
    const roll = this.rng.next();
    return this.basket(TICKET_POOLS, "small", roll < 0.5 ? 1 : roll < 0.85 ? 2 : 3);
  }

  private counterBasket(): Line[] {
    const count = this.rng.int(1, 4);
    const heavy = this.basket(HEAVY_POOLS, "small", Math.ceil(count / 2));
    return [...heavy, ...this.basket(LIGHT_POOLS, "small", count - heavy.length)];
  }

  private accountBasket(customer: CustomerInfo): Line[] {
    if (customer.vatCondition === "final_consumer" || customer.vatCondition === "vat_exempt") {
      return this.basket(this.rng.next() < 0.5 ? HEAVY_POOLS : LIGHT_POOLS, "small", this.rng.int(2, 4));
    }
    const large = customer.vatCondition === "vat_registered";
    const heavy = this.basket(HEAVY_POOLS, large ? "large" : this.rng.next() < 0.5 ? "large" : "small", this.rng.int(2, 4));
    return [...heavy, ...this.basket(LIGHT_POOLS, large ? "large" : "small", this.rng.int(0, 2))];
  }

  /** What an invoice of these lines at the customer's list prices will total (with VAT). */
  private async expectedTotal(customer: CustomerInfo, lines: readonly Line[]): Promise<string> {
    const prices = await getCurrentPrices(this.db, lines.map((line) => line.articleId));
    const items = lines.map((line) => {
      const article = this.articlesById.get(line.articleId)!;
      const price = prices.get(line.articleId)?.get(customer.priceListId ?? -1);
      if (price === undefined) throw new Error(`Seed: ${article.code} has no price for ${customer.legalName}.`);
      return { quantity: line.quantity, unitPrice: price, vatRate: article.vatRate };
    });
    return calculateDocumentTotals(items).total;
  }

  /** How a counter customer pays: cash, transfer, card, or split in two. */
  private paymentMix(total: string): PaymentLineInput[] {
    const roll = this.rng.next();
    const reference = () => `${this.rng.pick(TRANSFER_BANKS)} ${this.rng.int(100000, 999999)}`;
    if (roll < 0.5) return [{ method: "cash", amount: total }];
    if (roll < 0.72) return [{ method: "transfer", amount: total, reference: reference() }];
    if (roll < 0.88) return [{ method: "card", amount: total, reference: `Posnet ${this.rng.int(1000, 9999)}` }];
    const amount = toDecimal(total);
    const cash = amount.times(this.rng.int(30, 60)).dividedBy(100).dividedToIntegerBy(1000).times(1000);
    if (cash.lessThanOrEqualTo(0) || cash.greaterThanOrEqualTo(amount)) return [{ method: "cash", amount: total }];
    const other = this.rng.next() < 0.5 ? "transfer" : "card";
    return [
      { method: "cash", amount: toMoneyString(cash) },
      { method: other, amount: toMoneyString(amount.minus(cash)), reference: other === "transfer" ? reference() : null },
    ];
  }

  private expectStatus(result: FiscalDocumentResult, status: FiscalDocumentResult["status"], label: string) {
    if (result.status !== status) {
      throw new Error(
        `${label}: expected ${status}, got ${result.status} (${result.errors.map((e) => e.message).join("; ")})`,
      );
    }
  }

  private async itemsOf(documentId: number) {
    return this.db
      .select({ id: documentItems.id, articleId: documentItems.articleId, quantity: documentItems.quantity })
      .from(documentItems)
      .where(eq(documentItems.documentId, documentId))
      .orderBy(asc(documentItems.id));
  }

  /** `share` of each line, rounded down; lines that round to 0 are left out. */
  private async shareOf(documentId: number, share: number) {
    return (await this.itemsOf(documentId))
      .map((item) => ({
        originItemId: item.id,
        quantity: toQuantityString(toDecimal(item.quantity).times(share).floor()),
      }))
      .filter((line) => toDecimal(line.quantity).greaterThan(0));
  }

  // --- Flows ------------------------------------------------------------------------------------

  private async counterSale(customerName: string, lines?: Line[], authorizer = this.authorizer) {
    const customer = this.customer(customerName);
    const items = lines ?? this.counterBasket();
    const total = await this.expectedTotal(customer, items);
    const sale = await issueSale(
      this.db,
      authorizer,
      { customerId: customer.id, items, paymentTerm: "cash", cashPayments: this.paymentMix(total), deliverNow: true },
      this.actors.counter,
    );
    return sale.invoice;
  }

  private async accountSale(customerName: string, lines?: Line[], authorizer = this.authorizer) {
    const customer = this.customer(customerName);
    const sale = await issueSale(
      this.db,
      authorizer,
      { customerId: customer.id, items: lines ?? this.accountBasket(customer), paymentTerm: "account", deliverNow: true },
      this.actors.counter,
    );
    return sale.invoice;
  }

  private async accountInvoiceWithoutDelivery(customerName: string, lines?: Line[], authorizer = this.authorizer) {
    const customer = this.customer(customerName);
    return issueInvoice(
      this.db,
      authorizer,
      { customerId: customer.id, items: lines ?? this.accountBasket(customer), paymentTerm: "account" },
      this.actors.counter,
    );
  }

  /** The warehouse delivers `share` of every line of an invoice (null: everything left). */
  private async deliverFromInvoice(invoiceId: number, share: number | null) {
    const selection = share === null ? undefined : await this.shareOf(invoiceId, share);
    if (selection !== undefined && selection.length === 0) return;
    await issueDeliveryNote(this.db, { originId: invoiceId, selection }, this.actors.warehouse);
  }

  private quote(customerName: string, date: string, status: "issued" | "draft" = "issued") {
    return async () => {
      const customer = this.customer(customerName);
      const pools = customer.vatCondition === "vat_registered" || customer.vatCondition === "monotax";
      const items = pools ? this.accountBasket(customer) : this.counterBasket();
      const created = await createQuote(this.db, { customerId: customer.id, items, status }, this.actors.counter);
      if (status === "draft") return;
      const roll = this.rng.next();
      const paymentTerm = PAYER_PROFILES[customerName] === undefined ? "cash" : "account";
      if (roll < 0.45) {
        this.scheduleLater(this.later(date, this.rng.int(1, 6)), "quote → sale", async () => {
          const sale = await issueSale(this.db, this.authorizer, { originId: created.id, paymentTerm, deliverNow: true }, this.actors.counter);
          this.expectStatus(sale.invoice, "authorized", "quote → sale");
        });
      } else if (roll < 0.62) {
        this.scheduleLater(this.later(date, this.rng.int(1, 5)), "quote → partial sale", async () => {
          const items = await this.itemsOf(created.id);
          const selection = items
            .slice(0, Math.max(1, Math.ceil(items.length / 2)))
            .map((item) => ({ originItemId: item.id, quantity: item.quantity }));
          const sale = await issueSale(
            this.db,
            this.authorizer,
            { originId: created.id, selection, paymentTerm, deliverNow: true },
            this.actors.counter,
          );
          this.expectStatus(sale.invoice, "authorized", "quote → partial sale");
        });
      } else if (roll < 0.72) {
        this.scheduleLater(this.later(date, this.rng.int(2, 5)), "void quote", async () => {
          await voidDocument(this.db, created.id, this.actors.counter, "El cliente compró en otro lado");
        });
      }
      // Otherwise the quote is never converted.
    };
  }

  // --- Random daily traffic ---------------------------------------------------------------------

  private scheduleDailyTraffic(date: string): void {
    const day = weekday(date);
    const saturday = day === 6;
    const busy = day === 1 || day === 5;

    // Counter tickets: walk-in customers, small baskets, paid at once.
    const [min, max] = saturday ? TICKETS_PER_SATURDAY : TICKETS_PER_WEEKDAY;
    const tickets = Math.round(this.rng.int(busy ? min + 2 : min, max) * this.scale);
    for (let index = 0; index < tickets; index += 1) {
      const name = this.rng.next() < TICKET_GENERIC_SHARE ? GENERIC_FINAL_CONSUMER_NAME : this.rng.pick(CASH_CUSTOMERS);
      const lines = this.rng.next() < TICKET_BIG_SHARE ? this.counterBasket() : this.ticketBasket();
      this.schedule(date, this.randomMinute(date), "counter sale", async () => {
        this.expectStatus(await this.counterSale(name, lines), "authorized", "counter sale");
      });
    }
    if (saturday) return;

    if (this.rng.next() < 0.25 * this.scale) {
      const name = this.rng.pick(RANDOM_ACCOUNT_CUSTOMERS);
      this.schedule(date, this.randomMinute(date), "account sale", async () => {
        this.expectStatus(await this.accountSale(name), "authorized", "account sale");
      });
    }
    if (this.rng.next() < 0.4 * this.scale) {
      const roll = this.rng.next();
      const name =
        roll < 0.2
          ? GENERIC_FINAL_CONSUMER_NAME
          : roll < 0.45
            ? this.rng.pick(CASH_CUSTOMERS)
            : this.rng.pick(RANDOM_ACCOUNT_CUSTOMERS);
      this.schedule(date, this.randomMinute(date), "quote", this.quote(name, date));
    }
    this.schedule(date, at(17, 40), "collections", () => this.collections(date));
  }

  // --- Collections --------------------------------------------------------------------------------

  private receiptPayment(amount: string): PaymentLineInput[] {
    const roll = this.rng.next();
    if (roll < 0.55) {
      return [{ method: "transfer", amount, reference: `${this.rng.pick(TRANSFER_BANKS)} ${this.rng.int(100000, 999999)}` }];
    }
    if (roll < 0.85) {
      return [{ method: "check", amount, reference: `Cheque ${this.rng.pick(TRANSFER_BANKS)} N.º ${this.rng.int(10000000, 99999999)}` }];
    }
    return [{ method: "cash", amount }];
  }

  private async collections(date: string): Promise<void> {
    const index = this.dayIndex.get(date)!;
    for (const [name, profile] of Object.entries(PAYER_PROFILES)) {
      const customer = this.customer(name);
      const position = await customerPosition(this.db, customer.id);
      if (!toDecimal(position.balance).greaterThan(0)) continue;
      await this.collect(customer, profile, date, index, position.balance);
    }
  }

  private async collect(customer: CustomerInfo, profile: PayerProfile, date: string, index: number, balance: string) {
    const actor = index % 3 === 0 ? this.actors.admin : this.actors.counter;
    if (profile === "debtor") return;
    if (profile === "on_account") {
      if ((index + customer.id) % 11 !== 0 || toDecimal(balance).lessThan(100000)) return;
      const amount = toDecimal(balance).times("0.5").dividedToIntegerBy(10000).times(10000);
      await createReceipt(this.db, { customerId: customer.id, payments: this.receiptPayment(toMoneyString(amount)) }, actor);
      return;
    }
    const open = (await openInvoiceAmounts(this.db, customer.id)).filter((invoice) => toDecimal(invoice.open).greaterThan(0));
    if (open.length === 0) return;
    if (profile === "prompt") {
      // Each invoice is paid 10–20 days after its date.
      const due = open.filter((invoice) => invoice.date <= addDays(date, -(10 + (invoice.id % 11))));
      if (due.length === 0) return;
      const amount = toMoneyString(sum(due.map((invoice) => invoice.open)));
      await createReceipt(
        this.db,
        {
          customerId: customer.id,
          payments: this.receiptPayment(amount),
          applications: due.map((invoice) => ({ documentId: invoice.id, amount: invoice.open })),
        },
        actor,
      );
      return;
    }
    // partial: every ~two weeks, part of what is open, oldest invoices first.
    if ((index + customer.id) % 10 !== 0) return;
    const openTotal = sum(open.map((invoice) => invoice.open));
    let left = openTotal.times(this.rng.int(40, 70)).dividedBy(100).dividedToIntegerBy(10000).times(10000);
    if (left.lessThanOrEqualTo(0)) return;
    const amount = toMoneyString(left);
    const applications: { documentId: number; amount: string }[] = [];
    for (const invoice of open) {
      if (left.lessThanOrEqualTo(0)) break;
      const take = left.lessThan(invoice.open) ? left : toDecimal(invoice.open);
      applications.push({ documentId: invoice.id, amount: toMoneyString(take) });
      left = left.minus(take);
    }
    await createReceipt(this.db, { customerId: customer.id, payments: this.receiptPayment(amount), applications }, actor);
  }

  // --- Scripted scenario ----------------------------------------------------------------------

  private scheduleScenario(): void {
    this.schedulePriceChanges();
    this.scheduleStockpiles();
    this.scheduleDebtors();
    this.schedulePendingDeliveries();
    this.scheduleDeliveredLater();
    this.scheduleDeliveryFirst();
    this.scheduleCreditNotes();
    this.scheduleSpecialCases();
  }

  private schedulePriceChanges(): void {
    this.schedule(this.dayAt(SUPPLIER_LIST_UPDATE.daysAgo), at(7, 45), "supplier list import", async () => {
      const [supplier] = await this.db
        .select({ id: suppliers.id })
        .from(suppliers)
        .where(eq(suppliers.taxId, buildCuit("30", SUPPLIER_LIST_UPDATE.supplierTaxIdBody)));
      if (supplier === undefined) throw new Error("Seed: supplier of the list update not found.");
      const current = await this.db
        .select({ supplierCode: articles.supplierCode, cost: articles.cost })
        .from(articles)
        .where(eq(articles.supplierId, supplier.id))
        .orderBy(asc(articles.id));
      const factor = toDecimal(SUPPLIER_LIST_UPDATE.pct).dividedBy(100).plus(1);
      const rows = [
        "Codigo;Precio s/IVA",
        ...current.map((row) => `${row.supplierCode};${toMoneyString(toDecimal(row.cost).times(factor)).replace(".", ",")}`),
      ];
      await this.runImport("supplier_price_list", SUPPLIER_LIST_UPDATE.fileName, rows, { supplier_code: 0, cost: 1 }, {
        supplierId: supplier.id,
        costsIncludeVat: false,
        decimalSeparators: { cost: "," },
      });
    });

    this.schedule(this.dayAt(BULK_INCREASE.daysAgo), at(7, 40), "bulk increase", async () => {
      const [supplier] = await this.db
        .select({ id: suppliers.id })
        .from(suppliers)
        .where(eq(suppliers.taxId, buildCuit("30", BULK_INCREASE.supplierTaxIdBody)));
      if (supplier === undefined) throw new Error("Seed: supplier of the bulk increase not found.");
      const input = { percentage: BULK_INCREASE.pct, target: { type: "cost" as const }, supplierId: supplier.id };
      const preview = await previewBulkIncrease(this.db, input);
      await applyBulkIncrease(this.db, input, this.actors.admin, preview.fingerprint);
    });
  }

  private scheduleStockpiles(): void {
    for (const scenario of STOCKPILES) {
      const customer = this.customer(scenario.customer);
      const invoiceIds: number[] = [];
      for (const invoice of scenario.invoices) {
        this.schedule(this.dayAt(invoice.daysAgo), at(10, 15), "stockpile invoice", async () => {
          const items = this.lines(invoice.items);
          const cashPayments =
            invoice.paymentTerm === "cash"
              ? [{ method: "transfer" as const, amount: await this.expectedTotal(customer, items), reference: `${this.rng.pick(TRANSFER_BANKS)} ${this.rng.int(100000, 999999)}` }]
              : null;
          const result = await issueInvoice(
            this.db,
            this.authorizer,
            { customerId: customer.id, items, paymentTerm: invoice.paymentTerm, cashPayments, isStockpile: true },
            this.actors.counter,
          );
          this.expectStatus(result, "authorized", "stockpile invoice");
          invoiceIds.push(result.id);
        });
      }
      for (const delivery of scenario.deliveries) {
        this.schedule(this.dayAt(delivery.daysAgo), at(9, 20), "stockpile delivery", async () => {
          await issueStockpileDelivery(
            this.db,
            { customerId: customer.id, items: this.lines(delivery.items) },
            this.actors.warehouse,
          );
        });
      }
      const credit = scenario.creditNote;
      if (credit !== undefined) {
        this.schedule(this.dayAt(credit.daysAgo), at(11, 30), "stockpile credit note", async () => {
          const invoiceId = invoiceIds[0]!;
          const items = await this.itemsOf(invoiceId);
          const selection = credit.items.map(([code, quantity]) => {
            const item = items.find((candidate) => candidate.articleId === this.article(code).id);
            if (item === undefined) throw new Error(`Seed: ${code} is not on the stockpile invoice.`);
            return { originItemId: item.id, quantity: String(quantity) };
          });
          const result = await issueCreditNote(
            this.db,
            this.authorizer,
            { invoiceId, selection, notes: credit.notes },
            this.actors.admin,
          );
          this.expectStatus(result, "authorized", "stockpile credit note");
        });
      }
    }
  }

  /** Each debtor buys early in the window and again in the last weeks, and never pays. */
  private scheduleDebtors(): void {
    for (const [name, profile] of Object.entries(PAYER_PROFILES)) {
      if (profile !== "debtor") continue;
      for (const daysAgo of [this.rng.int(33, 55), this.rng.int(3, 25)]) {
        const date = this.dayAt(daysAgo);
        this.schedule(date, this.randomMinute(date), "debtor sale", async () => {
          this.expectStatus(await this.accountSale(name), "authorized", "debtor sale");
        });
      }
    }
  }

  /** Invoices delivered in parts by the warehouse, with goods still to deliver. */
  private schedulePendingDeliveries(): void {
    const buyers = PENDING_DELIVERY_BUYERS;
    [40, 36, 31, 27, 23, 19, 15, 11, 7, 3].forEach((daysAgo, position) => {
      const date = this.dayAt(daysAgo);
      const name = buyers[position % buyers.length]!;
      this.schedule(date, at(10, 40), "invoice to deliver later", async () => {
        const invoice = await this.accountInvoiceWithoutDelivery(name);
        this.expectStatus(invoice, "authorized", "invoice to deliver later");
        const first = this.later(date, this.rng.int(1, 3));
        if (position === 1) {
          // The customer cuts down the order before anything leaves.
          this.schedule(this.later(date, 1), at(8, 20), "credit note: reduced order", async () => {
            const [line] = await this.shareOf(invoice.id, 0.1);
            if (line === undefined) return;
            const result = await issueCreditNote(
              this.db,
              this.authorizer,
              { invoiceId: invoice.id, selection: [line], notes: NOTES.reducedOrder },
              this.actors.admin,
            );
            this.expectStatus(result, "authorized", "credit note: reduced order");
          });
        }
        this.schedule(first, at(9, 0), "partial delivery", () => this.deliverFromInvoice(invoice.id, 0.5));
        if (position % 2 === 0 && first !== null) {
          this.schedule(this.later(first, this.rng.int(2, 4)), at(9, 10), "second partial delivery", () =>
            this.deliverFromInvoice(invoice.id, 0.25),
          );
        }
      });
    });
  }

  /** Invoices delivered in two trips, the second one taking everything left. */
  private scheduleDeliveredLater(): void {
    [52, 44, 34, 20, 13].forEach((daysAgo, position) => {
      const date = this.dayAt(daysAgo);
      const name = DELIVERY_FIRST_BUYERS[(position + 2) % DELIVERY_FIRST_BUYERS.length]!;
      this.schedule(date, at(11, 5), "invoice delivered in two trips", async () => {
        const invoice = await this.accountInvoiceWithoutDelivery(name);
        this.expectStatus(invoice, "authorized", "invoice delivered in two trips");
        const first = this.later(date, this.rng.int(1, 2));
        this.schedule(first, at(8, 45), "first trip", () => this.deliverFromInvoice(invoice.id, 0.5));
        if (first !== null) {
          this.schedule(this.later(first, this.rng.int(2, 4)), at(8, 50), "last trip", () =>
            this.deliverFromInvoice(invoice.id, null),
          );
        }
      });
    });
  }

  /** Goods delivered to the site first and invoiced days later; the last ones not yet. */
  private scheduleDeliveryFirst(): void {
    [50, 43, 37, 29, 21, 16, 3, 2].forEach((daysAgo, position) => {
      const date = this.dayAt(daysAgo);
      const name = DELIVERY_FIRST_BUYERS[position % DELIVERY_FIRST_BUYERS.length]!;
      this.schedule(date, at(12, 10), "delivery note first", async () => {
        const customer = this.customer(name);
        const note = await issueDeliveryNote(
          this.db,
          { customerId: customer.id, items: this.basket(HEAVY_POOLS, "large", this.rng.int(2, 3)), notes: NOTES.deliveryFirst },
          this.actors.counter,
        );
        if (daysAgo <= 3) return; // Not invoiced yet: "entregado sin facturar".
        this.schedule(this.later(date, this.rng.int(2, 4)), at(16, 30), "invoice of a delivery note", async () => {
          const invoice = await issueInvoice(
            this.db,
            this.authorizer,
            { originId: note.id, paymentTerm: "account" },
            this.actors.counter,
          );
          this.expectStatus(invoice, "authorized", "invoice of a delivery note");
        });
      });
    });

    // A delivery note typed for the wrong customer, voided a few minutes later.
    const date = this.dayAt(33);
    this.schedule(date, at(10, 5), "voided delivery note", async () => {
      const customer = this.customer(DELIVERY_FIRST_BUYERS[0]!);
      const note = await issueDeliveryNote(
        this.db,
        { customerId: customer.id, items: this.basket(HEAVY_POOLS, "small", 2) },
        this.actors.counter,
      );
      this.schedule(date, at(10, 25), "void delivery note", async () => {
        await voidDeliveryNote(this.db, note.id, this.actors.counter, NOTES.voidedDeliveryNote);
      });
    });
  }

  private scheduleCreditNotes(): void {
    const creditNote = (
      label: string,
      invoice: () => Promise<FiscalDocumentResult>,
      sellDaysAgo: number,
      creditDaysAgo: number,
      input: { share?: { code: string; quantity: number }; returnsGoods: boolean; notes: string; actor: "admin" | "counter" },
    ) => {
      this.schedule(this.dayAt(sellDaysAgo), at(11, 20), label, async () => {
        const sold = await invoice();
        this.expectStatus(sold, "authorized", label);
        this.schedule(this.dayAt(creditDaysAgo), at(9, 40), `${label}: credit note`, async () => {
          let selection: { originItemId: number; quantity: string }[] | undefined;
          if (input.share !== undefined) {
            const articleId = this.article(input.share.code).id;
            const item = (await this.itemsOf(sold.id)).find((candidate) => candidate.articleId === articleId)!;
            selection = [{ originItemId: item.id, quantity: String(input.share.quantity) }];
          }
          const result = await issueCreditNote(
            this.db,
            this.authorizer,
            { invoiceId: sold.id, selection, returnsGoods: input.returnsGoods, notes: input.notes },
            this.actors[input.actor],
          );
          this.expectStatus(result, "authorized", `${label}: credit note`);
        });
      });
    };

    // Total credit notes ("anular la factura").
    creditNote("wrong invoice", () => this.accountInvoiceWithoutDelivery("Ingeniería del Fuerte S.R.L."), 33, 32, {
      returnsGoods: false,
      notes: NOTES.wrongInvoice,
      actor: "admin",
    });
    creditNote("returned sale", () => this.accountSale("Techos y Estructuras del Dique S.R.L."), 26, 24, {
      returnsGoods: true,
      notes: NOTES.totalReturn,
      actor: "admin",
    });
    creditNote("suspended site", () => this.accountSale("Estudio Movediza Arquitectos S.R.L."), 10, 8, {
      returnsGoods: true,
      notes: NOTES.totalReturnSecond,
      actor: "counter",
    });
    // Partial credit notes.
    creditNote(
      "leftover bags",
      () => this.accountSale("Hormigones Villa Italia S.A.", this.lines([["CEM001", 60], ["ARG002", 6], ["LHU002", 1200]])),
      37,
      35,
      { share: { code: "CEM001", quantity: 10 }, returnsGoods: true, notes: NOTES.partialReturn, actor: "counter" },
    );
    creditNote(
      "broken bricks",
      () => this.accountSale("Néstor Fabián Ochoa", this.lines([["LHU001", 1500], ["CEM002", 30]])),
      29,
      28,
      { share: { code: "LHU001", quantity: 80 }, returnsGoods: false, notes: NOTES.brokenBricks, actor: "admin" },
    );
  }

  private scheduleSpecialCases(): void {
    // Goods sold without stock: negative stock on purpose.
    this.schedule(this.dayAt(19), at(9, 55), "sale without stock", async () => {
      const result = await this.counterSale(GENERIC_FINAL_CONSUMER_NAME, this.lines([["MAL003", 4], ["ALC001", 3]]));
      this.expectStatus(result, "authorized", "sale without stock");
    });
    this.schedule(this.dayAt(8), at(10, 50), "sale above stock", async () => {
      const result = await this.accountSale("Estudio Paz & Machado Arquitectura S.A.S.", this.lines([["CEM007", 6], ["ADH003", 4]]));
      this.expectStatus(result, "authorized", "sale above stock");
    });

    // Estancia Don Aurelio buys during the window and leaves money in advance.
    for (const daysAgo of [48, 30, 16]) {
      const date = this.dayAt(daysAgo);
      this.schedule(date, this.randomMinute(date), "account sale", async () => {
        this.expectStatus(await this.accountSale(CREDIT_CUSTOMER), "authorized", "account sale");
      });
    }
    this.schedule(this.dayAt(5), at(16, 0), "advance payment", async () => {
      const customer = this.customer(CREDIT_CUSTOMER);
      const open = (await openInvoiceAmounts(this.db, customer.id)).filter((invoice) => toDecimal(invoice.open).greaterThan(0));
      const owed = sum(open.map((invoice) => invoice.open));
      const amount = owed.plus(350000).dividedBy(50000).ceil().times(50000);
      await createReceipt(
        this.db,
        {
          customerId: customer.id,
          payments: [{ method: "transfer", amount: toMoneyString(amount), reference: "Banco Provincia 548213" }],
          applications: open.map((invoice) => ({ documentId: invoice.id, amount: invoice.open })),
          notes: NOTES.advancePayment,
        },
        this.actors.admin,
      );
    });

    // Two quotes saved as drafts, still being worked on.
    for (const [daysAgo, name] of [
      [2, "Obras Civiles Tandilia S.R.L."],
      [1, "Diego Hernán Bustamante"],
    ] as const) {
      const date = this.dayAt(daysAgo);
      this.schedule(date, at(11, 45), "draft quote", this.quote(name, date, "draft"));
    }

    // ARCA rejects one invoice (it stays voided, without number).
    this.schedule(this.dayAt(20), at(12, 15), "invoice rejected by ARCA", async () => {
      const customer = this.customer("Sebastián Ariel Coria");
      const result = await issueInvoice(
        this.db,
        failingAuthorizer(this.authorizer, { mode: "rejected" }),
        { customerId: customer.id, items: this.counterBasket(), paymentTerm: "cash" },
        this.actors.counter,
      );
      this.expectStatus(result, "voided", "invoice rejected by ARCA");
    });

    // The last business day before today, ARCA stops answering: three invoices wait for CAE.
    const last = this.dayAt(1);
    this.schedule(last, at(18, 10), "sale pending CAE", async () => {
      const result = await this.counterSale(
        GENERIC_FINAL_CONSUMER_NAME,
        undefined,
        failingAuthorizer(this.authorizer, { mode: "unavailable" }),
      );
      this.expectStatus(result, "pending_cae", "sale pending CAE");
    });
    this.schedule(last, at(18, 20), "account sale pending CAE", async () => {
      const result = await this.accountSale(
        "Constructora Sierras del Tandil S.A.",
        undefined,
        failingAuthorizer(this.authorizer, { mode: "unavailable" }),
      );
      this.expectStatus(result, "pending_cae", "account sale pending CAE");
    });
    this.schedule(last, at(18, 30), "invoice with lost answer", async () => {
      const result = await this.accountInvoiceWithoutDelivery(
        "Hormigones Villa Italia S.A.",
        undefined,
        failingAuthorizer(this.authorizer, { mode: "flaky", calls: 1 }),
      );
      this.expectStatus(result, "pending_cae", "invoice with lost answer");
    });
  }
}

/** Articles the random baskets sell. */
const SOLD_CODES: ReadonlySet<string> = new Set(
  [...HEAVY_POOLS, ...LIGHT_POOLS, ...TICKET_POOLS].flatMap((pool) =>
    pool.positions.map((position) => `${pool.prefix}${String(position).padStart(3, "0")}`),
  ),
);

/** Leaves money in advance (customer credit) near the end of the window. */
const CREDIT_CUSTOMER = "Estancia Don Aurelio S.A.";

/** Account customers of the random daily sales and quotes. */
const RANDOM_ACCOUNT_CUSTOMERS: readonly string[] = Object.keys(PAYER_PROFILES).filter(
  (name) => name !== CREDIT_CUSTOMER,
);

const PENDING_DELIVERY_BUYERS: readonly string[] = [
  "Constructora Sierras del Tandil S.A.",
  "Desarrollos La Cascada S.A.",
  "Hormigones Villa Italia S.A.",
  "Inmobiliaria y Constructora Calvario S.A.",
  "Metalúrgica El Centinela S.A.",
  "Rubén Darío Altamirano",
  "Ingeniería del Fuerte S.R.L.",
];

const DELIVERY_FIRST_BUYERS: readonly string[] = [
  "Desarrollos La Cascada S.A.",
  "Constructora Sierras del Tandil S.A.",
  "Inmobiliaria y Constructora Calvario S.A.",
  "Jorge Luis Ramírez",
  "Estudio Paz & Machado Arquitectura S.A.S.",
];

// ---------------------------------------------------------------------------------------------
// Summary (what `pnpm db:seed` prints).
// ---------------------------------------------------------------------------------------------

export async function summarizeOperations(db: Db, today: string): Promise<OperationsSeedSummary> {
  const byTypeStatus = await db
    .select({ type: documents.type, status: documents.status, count: sql<number>`count(*)::int` })
    .from(documents)
    .groupBy(documents.type, documents.status)
    .orderBy(documents.type, documents.status);
  const documentCounts: Record<string, number> = {};
  for (const row of byTypeStatus) documentCounts[`${row.type} ${row.status}`] = Number(row.count);

  const [tickets] = await db
    .select({ count: sql<number>`count(*)::int`, days: sql<number>`count(distinct ${documents.date})::int` })
    .from(documents)
    .where(
      sql`${documents.type} = 'invoice' and ${documents.status} = 'authorized' and ${documents.paymentTerm} = 'cash' and not ${documents.isStockpile}`,
    );

  const balances = await db.select({ balance: accountBalances.balance }).from(accountBalances);
  const positive = balances.filter((row) => toDecimal(row.balance).greaterThan(0));
  const negative = balances.filter((row) => toDecimal(row.balance).lessThan(0));

  const [negativeStock] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(currentStock)
    .where(sql`${currentStock.quantity} < 0`);
  const [stockpileCustomers] = await db
    .select({ count: sql<number>`count(distinct ${stockpileMovements.customerId})::int` })
    .from(stockpileMovements);
  const [stockpileCustomersPending] = await db
    .select({ count: sql<number>`count(distinct ${pendingStockpile.customerId})::int` })
    .from(pendingStockpile)
    .where(sql`${pendingStockpile.quantity} > 0`);
  const owed = await listPendingByArticle(db);
  const windowStart = addDays(today, -(WINDOW_DAYS - 1));
  const [priceChanges] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(priceHistory)
    .where(sql`(${priceHistory.createdAt} at time zone 'America/Argentina/Buenos_Aires')::date >= ${windowStart}::date`);

  return {
    documents: documentCounts,
    counterTickets: Number(tickets?.count ?? 0),
    businessDays: Number(tickets?.days ?? 0),
    receivables: toMoneyString(sum(positive.map((row) => row.balance))),
    debtors: positive.length,
    customerCredit: toMoneyString(sum(negative.map((row) => row.balance)).negated()),
    customersWithCredit: negative.length,
    articlesWithNegativeStock: Number(negativeStock?.count ?? 0),
    pendingDeliveries: (await listPendingDeliveries(db)).length,
    deliveredNotInvoiced: (await listDeliveredNotInvoiced(db)).length,
    stockpileCustomers: Number(stockpileCustomers?.count ?? 0),
    stockpileCustomersPending: Number(stockpileCustomersPending?.count ?? 0),
    stockpileArticlesOwed: owed.filter((row) => toDecimal(row.pending).greaterThan(0)).length,
    stockpileShortages: owed.filter((row) => toDecimal(row.shortage).greaterThan(0)).length,
    priceChangesInWindow: Number(priceChanges?.count ?? 0),
  };
}
