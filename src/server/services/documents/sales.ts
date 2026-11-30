import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";

import { DomainError } from "@/domain/errors";
import { type Decimal, ZERO, formatQuantity, toDecimal, toQuantityString } from "@/domain/money";
import type { InvoiceAuthorizer } from "@/server/arca/types";
import { articles, auditLog, documentItems, documents } from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import type { Actor } from "../audit";

import { loadChain } from "./chain";
import type { ConversionSelectionLine } from "./conversion";
import { type IssuedDeliveryNote, createDeliveryNoteInTransaction } from "./delivery-notes";
import type { FiscalDocumentResult, InvoicingOptions } from "./fiscal";
import { CLIENT_REQUEST_ID_WINDOW_HOURS, type IssueInvoiceInput, issueInvoice } from "./invoices";
import { DOCUMENT_ENTITY, lockChain } from "./write";

// "Facturar y entregar" in one step (T12, DECISIONES 9 and 64).

/** Part of one invoice line to deliver now. */
export interface DeliverySelectionLine {
  /**
   * 0-based position of the line in the invoice being issued: the order of `items` for a direct
   * invoice, of `selection` for one made from an origin with a selection, or of the origin's
   * lines that still had something to invoice when there is no selection.
   */
  line: number;
  /** Greater than zero, up to 3 decimals. */
  quantity: string;
}

export type IssueSaleInput = IssueInvoiceInput & {
  /** Deliver the goods in the same step (a delivery note made from the invoice). */
  deliverNow: boolean;
  /** Only with `deliverNow`; omitted = everything that is left to deliver of the invoice. */
  deliverySelection?: readonly DeliverySelectionLine[];
};

export type SaleDelivery =
  /** `deliverNow` was false. */
  | { status: "not_requested" }
  /**
   * The delivery note was issued, in the same transaction that created the invoice (before ARCA
   * was asked). `beforeAuthorization`: the invoice is not `authorized` (yet): it stayed
   * `pending_cae` and the goods left anyway (a delivery note needs no CAE), or ARCA rejected it.
   * `invoiceVoided`: ARCA rejected the invoice right away; the delivery note stays (the goods
   * left the yard) and shows up as delivered, not invoiced (`listDeliveredNotInvoiced`): invoice
   * that delivery note once the problem is fixed (DECISIONES 64).
   */
  | {
      status: "delivered";
      deliveryNote: IssuedDeliveryNote;
      beforeAuthorization: boolean;
      invoiceVoided?: boolean;
    }
  /** Everything of the invoice had already been delivered (e.g. through its quote). */
  | { status: "nothing_to_deliver" }
  /** ARCA rejected the invoice (`voided`) and nothing had to be delivered. */
  | { status: "invoice_voided" }
  /**
   * Kept for compatibility: no current path returns it (a delivery that cannot be issued rolls
   * the invoice back and `issueSale` throws the `DomainError` before anything is written).
   */
  | { status: "failed"; error: DomainError };

export interface SaleResult {
  invoice: FiscalDocumentResult;
  delivery: SaleDelivery;
  /**
   * True when `clientRequestId` matched an invoice already issued (double click, a retry after a
   * timeout): `invoice` is THAT invoice and `delivery` its existing delivery note (its
   * `stockWarnings` are not recomputed: empty). Nothing was written by this call.
   */
  reused?: boolean;
  /**
   * The status of the reused invoice's delivery could not be read (database error after the
   * invoice was found): `delivery` says `nothing_to_deliver`, check the invoice's delivery notes.
   */
  deliveryUnknown?: boolean;
  /**
   * The same `clientRequestId` had already been issued, rejected by ARCA and DELIVERED: this
   * call issued a new invoice but did not deliver again (`nothing_to_deliver`); these are the
   * delivery notes that took the goods (invoice them, or void them, by hand).
   */
  earlierDeliveryNoteIds?: number[];
}

function assertSelectionShape(selection: readonly DeliverySelectionLine[]): void {
  for (const line of selection) {
    if (!Number.isInteger(line.line) || line.line < 0) {
      throw new DomainError("invalid_delivery_selection");
    }
    let quantity: Decimal;
    try {
      quantity = toDecimal(line.quantity);
    } catch {
      throw new DomainError("invalid_quantity");
    }
    if (quantity.lessThanOrEqualTo(0) || quantity.decimalPlaces() > 3) {
      throw new DomainError("invalid_quantity");
    }
  }
}

/**
 * What to deliver of invoice `invoiceId` now, as a selection over its items, bounded by what is
 * left to deliver in the whole chain (locks the chain root). A line above what is left throws
 * `conversion_quantity_exceeded`: it runs in the transaction that creates the invoice, so the
 * throw writes nothing.
 */
async function planDelivery(
  tx: Db,
  invoiceId: number,
  selection: readonly DeliverySelectionLine[] | undefined,
): Promise<ConversionSelectionLine[]> {
  const { root } = await lockChain(tx, invoiceId);
  const chain = await loadChain(tx, root.id);
  const items = await tx
    .select({ id: documentItems.id, articleCode: articles.code })
    .from(documentItems)
    .innerJoin(articles, eq(articles.id, documentItems.articleId))
    .where(eq(documentItems.documentId, invoiceId))
    .orderBy(asc(documentItems.id));

  if (selection === undefined) {
    return items
      .map((item) => ({ item, left: chain.remaining(item.id, "delivery_note") }))
      .filter(({ left }) => left.greaterThan(0))
      .map(({ item, left }) => ({ originItemId: item.id, quantity: toQuantityString(left) }));
  }

  const requested = new Map<number, Decimal>();
  for (const line of selection) {
    if (line.line >= items.length) throw new DomainError("invalid_delivery_selection");
    requested.set(line.line, (requested.get(line.line) ?? ZERO).plus(toDecimal(line.quantity)));
  }
  const plan: ConversionSelectionLine[] = [];
  for (const [index, quantity] of [...requested].sort(([a], [b]) => a - b)) {
    const item = items[index]!;
    const left = chain.remaining(item.id, "delivery_note");
    if (quantity.greaterThan(left)) {
      throw new DomainError("conversion_quantity_exceeded", {
        code: item.articleCode,
        remaining: formatQuantity(left),
      });
    }
    plan.push({ originItemId: item.id, quantity: toQuantityString(quantity) });
  }
  return plan;
}

/** Same audit action `issueInvoice` writes the idempotency key with (invoices.ts). */
const CLIENT_REQUEST_ACTION = "client_request";

function requestKeyOf(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text === "" ? null : text;
}

/**
 * Issued delivery notes made from OTHER invoices of the same customer and `clientRequestId`
 * (recent, any status). `issueInvoice` only reuses a pending or authorized invoice, so after an
 * ARCA rejection a resubmit creates a new one: its goods already left with the first delivery
 * note and must not leave again.
 */
async function deliveredForSameRequest(
  tx: Db,
  invoiceId: number,
  customerId: number,
  clientRequestId: string,
): Promise<number[]> {
  const earlier = tx
    .select({ id: documents.id })
    .from(documents)
    .innerJoin(
      auditLog,
      and(
        eq(auditLog.entity, DOCUMENT_ENTITY),
        eq(auditLog.entityId, documents.id),
        eq(auditLog.action, CLIENT_REQUEST_ACTION),
      ),
    )
    .where(
      and(
        eq(documents.customerId, customerId),
        eq(documents.type, "invoice"),
        ne(documents.id, invoiceId),
        sql`${documents.createdAt} > now() - make_interval(hours => ${CLIENT_REQUEST_ID_WINDOW_HOURS})`,
        sql`${auditLog.data}->>'clientRequestId' = ${clientRequestId}`,
      ),
    );
  const rows = await tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.type, "delivery_note"),
        eq(documents.status, "issued"),
        inArray(documents.originId, earlier),
      ),
    )
    .orderBy(asc(documents.id));
  return rows.map((row) => row.id);
}

/** The first issued delivery note made from `invoiceId`, as `issueSale` returns it. */
async function existingDelivery(db: Db, invoiceId: number): Promise<IssuedDeliveryNote | null> {
  const [row] = await db
    .select({
      id: documents.id,
      number: documents.number,
      date: documents.date,
      customerId: documents.customerId,
      originId: documents.originId,
    })
    .from(documents)
    .where(
      and(
        eq(documents.originId, invoiceId),
        eq(documents.type, "delivery_note"),
        eq(documents.status, "issued"),
      ),
    )
    .orderBy(asc(documents.id))
    .limit(1);
  return row === undefined ? null : { ...row, status: "issued", stockWarnings: [] };
}

function deliveryOf(invoice: FiscalDocumentResult, note: IssuedDeliveryNote | null): SaleDelivery {
  if (note === null) {
    return invoice.status === "voided" ? { status: "invoice_voided" } : { status: "nothing_to_deliver" };
  }
  return {
    status: "delivered",
    deliveryNote: note,
    beforeAuthorization: invoice.status !== "authorized",
    ...(invoice.status === "voided" ? { invoiceVoided: true } : {}),
  };
}

/**
 * Issues an invoice (exactly like `issueInvoice`) and, with `deliverNow`, delivers its goods.
 *
 * - The delivery note is made FROM the invoice and issued, with its stock movements, inside the
 *   transaction that creates the `pending_cae` invoice (`InvoicingOptions.onCreated`), before
 *   ARCA is asked: invoice and delivery note exist together or not at all. A delivery note needs
 *   no CAE (CLAUDE.md), so the goods leave whatever ARCA answers.
 * - Authorized now, left `pending_cae` (ARCA unreachable, its answer lost, `processingFailed`),
 *   authorized later by a retry or an adoption: nothing more is delivered, ever.
 * - Rejected by ARCA right away (`voided`): the delivery note stays (the goods left the yard) and
 *   the result says so (`delivered` with `invoiceVoided`); it shows up as delivered, not
 *   invoiced (DECISIONES 64).
 * - Idempotent with `clientRequestId` (sequential or concurrent double click, the invoice pending
 *   or authorized): returns the SAME invoice and its existing delivery note (`reused`), never a
 *   second delivery. After a rejection a resubmit issues a new invoice but does not deliver again
 *   (`earlierDeliveryNoteIds`).
 *
 * Throws, before anything is written: `conversion_quantity_exceeded` (a `deliverySelection`
 * above what is left), `invalid_delivery_selection`, `invalid_quantity`,
 * `stockpile_delivery_not_available` (T17) and whatever `issueInvoice` throws. Once the invoice
 * is saved it does not throw (like `issueInvoice`).
 */
export async function issueSale(
  db: Db,
  authorizer: InvoiceAuthorizer,
  input: IssueSaleInput,
  actor: Actor,
  options: InvoicingOptions = {},
): Promise<SaleResult> {
  if (!input.deliverNow) {
    if (input.deliverySelection !== undefined) throw new DomainError("invalid_delivery_selection");
    return {
      invoice: await issueInvoice(db, authorizer, input, actor, options),
      delivery: { status: "not_requested" },
    };
  }
  if (input.isStockpile) throw new DomainError("stockpile_delivery_not_available");
  const selection = input.deliverySelection;
  if (selection !== undefined) {
    if (selection.length === 0) throw new DomainError("invalid_delivery_selection");
    assertSelectionShape(selection);
  }
  const requestKey = requestKeyOf(input.clientRequestId);

  // Set inside the creating transaction (`as` keeps TypeScript from narrowing it to null).
  let created = null as { note: IssuedDeliveryNote | null; earlier: number[] } | null;

  const onCreated: InvoicingOptions["onCreated"] = async (tx, documentId, createdBy) => {
    created = null;
    if (options.onCreated !== undefined) await options.onCreated(tx, documentId, createdBy);
    const [invoice] = await tx
      .select({ isStockpile: documents.isStockpile, customerId: documents.customerId })
      .from(documents)
      .where(eq(documents.id, documentId));
    if (invoice === undefined) throw new DomainError("document_not_found");
    if (invoice.isStockpile) throw new DomainError("stockpile_delivery_not_available");
    const plan = await planDelivery(tx, documentId, selection);
    const earlier =
      requestKey === null ? [] : await deliveredForSameRequest(tx, documentId, invoice.customerId, requestKey);
    const note =
      plan.length === 0 || earlier.length > 0
        ? null
        : await createDeliveryNoteInTransaction(tx, { originId: documentId, selection: plan }, createdBy);
    created = { note, earlier };
  };

  const invoice = await issueInvoice(db, authorizer, input, actor, { ...options, onCreated });
  const mine = created as { note: IssuedDeliveryNote | null; earlier: number[] } | null;

  if (mine !== null) {
    return {
      invoice,
      delivery: deliveryOf(invoice, mine.note),
      ...(mine.earlier.length > 0 ? { earlierDeliveryNoteIds: mine.earlier } : {}),
    };
  }

  // `onCreated` did not run: `clientRequestId` matched an invoice issued before.
  try {
    return { invoice, delivery: deliveryOf(invoice, await existingDelivery(db, invoice.id)), reused: true };
  } catch {
    return { invoice, delivery: { status: "nothing_to_deliver" }, reused: true, deliveryUnknown: true };
  }
}
