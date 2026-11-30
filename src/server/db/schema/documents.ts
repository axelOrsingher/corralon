import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import type { PaymentLine } from "../../../domain/payments";
import { FISCAL_DOCUMENT_TYPES } from "../../../domain/types";

import { articles, units } from "./catalog";
import { createdAt, id, money, percentage, quantity } from "./columns";
import { users } from "./company";
import { customers } from "./customers";
import {
  arcaEnvironment,
  authorizationOutcome,
  authorizationVerification,
  authorizerKind,
  documentLetter,
  documentStatus,
  documentType,
  paymentMethod,
  paymentTerm,
} from "./enums";

/** `'invoice', 'credit_note', 'debit_note'`, inlined in CHECK constraints (no bind params there). */
const fiscalTypesSql = sql.raw(FISCAL_DOCUMENT_TYPES.map((type) => `'${type}'`).join(", "));

export const documents = pgTable(
  "documents",
  {
    id: id(),
    type: documentType("type").notNull(),
    letter: documentLetter("letter").notNull(),
    pointOfSale: integer("point_of_sale").notNull(),
    /**
     * Null until the document is numbered: drafts, and invoices waiting for the authorizer
     * (pending_cae). Fiscal numbers come from the authorizer, internal ones from
     * document_sequences.
     */
    number: integer("number"),
    /** Business date, set by the service (not by the DB clock, which runs in UTC). */
    date: date("date", { mode: "string" }).notNull(),
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id),
    /** User who created the document. Voiding is recorded in audit_log. */
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    status: documentStatus("status").notNull().default("draft"),
    cae: text("cae"),
    caeDueDate: date("cae_due_date", { mode: "string" }),
    netAmount: money("net_amount").notNull().default("0.00"),
    vatAmount: money("vat_amount").notNull().default("0.00"),
    total: money("total").notNull().default("0.00"),
    /** Document this one was created from (quote -> invoice, invoice -> credit note...). */
    originId: integer("origin_id").references((): AnyPgColumn => documents.id),
    isStockpile: boolean("is_stockpile").notNull().default(false),
    /** Free text printed on the document ("entregar por la tarde"). Null when empty. */
    notes: text("notes"),
    /**
     * Credit notes only: the goods come back to the warehouse (T12 writes the `return` stock
     * movement). Always false for every other type.
     */
    returnsGoods: boolean("returns_goods").notNull().default(false),
    /**
     * Invoices only: `cash` (a receipt cancels it in the same step, T16) or `account`. Null for
     * every other type.
     */
    paymentTerm: paymentTerm("payment_term"),
    /**
     * Cash invoices only: the means of payment given at the sale (`PaymentLine[]`, adding up to
     * the total), so the receipt that T16 issues when the invoice is authorized (also later, by
     * a retry) uses them. Null = one `cash` payment for the total. Frozen outside draft.
     */
    cashPayments: jsonb("cash_payments").$type<PaymentLine[]>(),
    createdAt: createdAt(),
  },
  // Custom SQL in migrations/0002 (Drizzle does not model triggers): a non-draft document
  // cannot be deleted and its header is frozen (DECISIONES 57).
  (t) => [
    uniqueIndex("documents_number_unique")
      .on(t.type, t.letter, t.pointOfSale, t.number)
      .where(sql`${t.number} is not null`),
    index("documents_customer_date_idx").on(t.customerId, t.date),
    index("documents_type_date_idx").on(t.type, t.date),
    index("documents_date_idx").on(t.date),
    index("documents_status_idx").on(t.status),
    index("documents_origin_id_idx").on(t.originId),
    index("documents_user_id_idx").on(t.userId),
    // An authorized document always has its CAE and its number.
    check(
      "documents_authorized_has_cae",
      sql`${t.status} <> 'authorized' or (${t.cae} is not null and ${t.number} is not null)`,
    ),
    // Fiscal documents are A or B; internal ones are X.
    check(
      "documents_letter_matches_type",
      sql`(${t.type} in (${fiscalTypesSql}) and ${t.letter} in ('A', 'B')) or (${t.type} not in (${fiscalTypesSql}) and ${t.letter} = 'X')`,
    ),
    check("documents_returns_goods_credit_note", sql`not ${t.returnsGoods} or ${t.type} = 'credit_note'`),
    check("documents_payment_term_invoice", sql`${t.paymentTerm} is null or ${t.type} = 'invoice'`),
    check(
      "documents_cash_payments_cash_invoice",
      sql`${t.cashPayments} is null or (${t.type} = 'invoice' and ${t.paymentTerm} = 'cash')`,
    ),
    // A fiscal document that ARCA rejected releases its number: the number was not used and the
    // next document of the sequence takes it (docs/ARCA.md). The attempt keeps it in the log.
    check(
      "documents_voided_fiscal_without_number",
      sql`${t.status} <> 'voided' or ${t.type} not in (${fiscalTypesSql}) or ${t.number} is null`,
    ),
  ],
);

/**
 * Log of every attempt to authorize a fiscal document (T11, docs/ARCA.md contract (a)): the
 * attempted number and the whole request are stored and committed BEFORE calling the
 * authorizer, the answer is written afterwards. Shows the counter why a document is pending or
 * was rejected, and lets a retry recognise an attempt whose answer was lost (`queryVoucher` +
 * `isSameVoucher` against `request`). Rows are only inserted and then completed once
 * (outcome / verification); nothing is deleted.
 */
export const documentAuthorizationAttempts = pgTable(
  "document_authorization_attempts",
  {
    id: id(),
    documentId: integer("document_id")
      .notNull()
      .references(() => documents.id),
    pointOfSale: integer("point_of_sale").notNull(),
    /** ARCA `CbteTipo` (1 invoice A, 6 invoice B, 3 credit note A, 8 credit note B...). */
    voucherType: integer("voucher_type").notNull(),
    /** Number asked for; null when nothing was sent (`not_sent`). */
    number: integer("number"),
    issueDate: date("issue_date", { mode: "string" }),
    /** `AuthorizationRequest` exactly as sent; null when nothing was sent. */
    request: jsonb("request"),
    outcome: authorizationOutcome("outcome").notNull(),
    /** Result of the `queryVoucher` that resolved an unknown outcome (`sent` / `unavailable`). */
    verification: authorizationVerification("verification"),
    /** `UnavailableReason` when ARCA could not be reached. */
    unavailableReason: text("unavailable_reason"),
    /** Technical detail for the admin (not for the counter). */
    detail: text("detail"),
    /** `ArcaMessage[]` of a rejection. */
    errors: jsonb("errors"),
    /** `ArcaMessage[]` ARCA attached (it can authorize with observations). */
    observations: jsonb("observations"),
    cae: text("cae"),
    /**
     * Authorizer that made this attempt (migration 0005): `mock` (demo) or `real`. Null on rows
     * written before it existed (the PDF then infers it, DECISIONES 65).
     */
    authorizer: authorizerKind("authorizer"),
    /** Environment of the real authorizer; null for the mock and for old rows. */
    environment: arcaEnvironment("environment"),
    /** Null for system actions (an automatic retry). */
    userId: integer("user_id").references(() => users.id),
    createdAt: createdAt(),
    /** When the outcome or the verification was recorded. */
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    index("document_authorization_attempts_document_id_idx").on(t.documentId),
    index("document_authorization_attempts_user_id_idx").on(t.userId),
    check(
      "document_authorization_attempts_sent_has_request",
      sql`${t.outcome} = 'not_sent' or (${t.number} is not null and ${t.issueDate} is not null and ${t.request} is not null)`,
    ),
    // Only the real authorizer has an ARCA environment.
    check(
      "document_authorization_attempts_environment_real",
      sql`${t.environment} is null or ${t.authorizer} = 'real'`,
    ),
  ],
);

/**
 * Serializes "last authorized number -> authorize" per (point of sale, ARCA voucher type)
 * across processes (docs/ARCA.md contract (f)). The authorizer call cannot run inside a
 * transaction (the attempt must be committed before it), so the lock is a lease row instead of
 * a row lock: acquired with an upsert that only wins when the row is free or expired, released
 * when done. A process that dies holding it blocks that sequence until `expires_at`.
 */
export const fiscalSequenceLeases = pgTable(
  "fiscal_sequence_leases",
  {
    pointOfSale: integer("point_of_sale").notNull(),
    voucherType: integer("voucher_type").notNull(),
    holder: text("holder").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.pointOfSale, t.voucherType] })],
);

export const documentItems = pgTable(
  "document_items",
  {
    id: id(),
    documentId: integer("document_id")
      .notNull()
      .references(() => documents.id),
    articleId: integer("article_id")
      .notNull()
      .references(() => articles.id),
    /** Snapshot of the article description at the time of the document. */
    description: text("description").notNull(),
    quantity: quantity("quantity").notNull(),
    unitId: integer("unit_id")
      .notNull()
      .references(() => units.id),
    /** Without VAT. */
    unitPrice: money("unit_price").notNull(),
    discountPct: percentage("discount_pct").notNull().default("0.00"),
    vatRate: percentage("vat_rate").notNull(),
    /** Net amount of the line (after discount, without VAT). */
    subtotal: money("subtotal").notNull(),
    /**
     * Item of the origin document this one was copied from (null when typed). Following it up
     * reaches the root item of the chain; what was already invoiced / delivered / credited is
     * summed over the items below each node (DECISIONES 49).
     */
    originItemId: integer("origin_item_id").references((): AnyPgColumn => documentItems.id),
    createdAt: createdAt(),
  },
  // Custom SQL in migrations/0002: items of a non-draft document cannot be updated or deleted.
  (t) => [
    index("document_items_document_id_idx").on(t.documentId),
    index("document_items_origin_item_id_idx").on(t.originItemId),
    index("document_items_article_id_idx").on(t.articleId),
    index("document_items_unit_id_idx").on(t.unitId),
    check("document_items_quantity_positive", sql`${t.quantity} > 0`),
    check("document_items_unit_price_not_negative", sql`${t.unitPrice} >= 0`),
    check("document_items_discount_pct_range", sql`${t.discountPct} between 0 and 100`),
  ],
);

/**
 * Counters for internally numbered documents (quotes, delivery notes, receipts; decision 11).
 * A numbering counter is not a balance, so it is the one place where a number is overwritten:
 * the service increments it with INSERT ... ON CONFLICT DO UPDATE ... RETURNING, which locks
 * the row until the transaction that inserts the document ends.
 * Invoices and credit notes are numbered by the InvoiceAuthorizer and never use this table.
 */
export const documentSequences = pgTable(
  "document_sequences",
  {
    type: documentType("type").notNull(),
    letter: documentLetter("letter").notNull(),
    pointOfSale: integer("point_of_sale").notNull(),
    lastNumber: integer("last_number").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.type, t.letter, t.pointOfSale] }),
    check("document_sequences_last_number_not_negative", sql`${t.lastNumber} >= 0`),
  ],
);

/** Means of payment of a receipt (a document of type `receipt`). */
export const payments = pgTable(
  "payments",
  {
    id: id(),
    receiptId: integer("receipt_id")
      .notNull()
      .references(() => documents.id),
    method: paymentMethod("method").notNull(),
    amount: money("amount").notNull(),
    reference: text("reference"),
    createdAt: createdAt(),
  },
  (t) => [
    index("payments_receipt_id_idx").on(t.receiptId),
    check("payments_amount_positive", sql`${t.amount} > 0`),
  ],
);

/** How much of a receipt cancels which document (decision 7). */
export const paymentApplications = pgTable(
  "payment_applications",
  {
    id: id(),
    receiptId: integer("receipt_id")
      .notNull()
      .references(() => documents.id),
    documentId: integer("document_id")
      .notNull()
      .references(() => documents.id),
    amount: money("amount").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("payment_applications_receipt_id_idx").on(t.receiptId),
    index("payment_applications_document_id_idx").on(t.documentId),
    check("payment_applications_amount_positive", sql`${t.amount} > 0`),
  ],
);
