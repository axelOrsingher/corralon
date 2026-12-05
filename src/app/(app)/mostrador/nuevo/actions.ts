"use server";

import { z } from "zod";

import type { EditorArticle } from "@/components/documents/editor-state";
import {
  type NoteRef,
  type SaleOutcome,
  type StoredSaleFacts,
  deliveryNoteLabel,
  saleOutcome,
  stockWarningTexts,
} from "@/components/documents/outcomes";
import { isDomainError } from "@/domain/errors";
import { PAYMENT_METHODS, PAYMENT_TERMS } from "@/domain/types";
import { t } from "@/i18n/es";
import { type ActionResult, domainFailure } from "@/lib/action-result";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import type { Db } from "@/server/db/types";
import { getAppInvoiceAuthorizer } from "@/server/invoice-authorizer";
import {
  type CounterArticle,
  type CounterCustomer,
  draftRequestKey,
  findSaleOfDraft,
  getCounterArticles,
  getCounterCustomer,
  getDocumentRefs,
  getSaleFacts,
  searchCounterArticles,
  searchCounterCustomers,
} from "@/server/services/counter";
import {
  createQuote,
  deleteDraft,
  documentLabel,
  getDocument,
  issueDeliveryNote,
  issueDocument,
  issueSale,
  updateDraft,
} from "@/server/services/documents";

import {
  afterCommit,
  clientRequestIdSchema,
  idSchema,
  invalidInput,
  revalidateAfterCommit,
  shareLinksAfterCommit,
} from "../comprobantes/action-helpers";
import { documentPath, editorPath } from "../comprobantes/paths";
import { receiptPath } from "../cuenta-corriente/paths";
import type { ShareLinks } from "../comprobantes/share";

// Server actions of the document editor (T14). Each one checks the role first, validates its
// input with zod and calls the documents service, which recomputes prices, totals and letters:
// nothing computed by the browser is trusted except the explicit, audited unit price override.
// Once a document is committed nothing throws back to the screen: what fails afterwards (share
// links, deleting the draft) comes back as a warning on the success result (DECISIONES 77).

const decimalText = z.string().trim().min(1).max(24);

const itemSchema = z.object({
  articleId: idSchema,
  quantity: decimalText,
  discountPct: decimalText.optional(),
  unitPrice: decimalText.optional(),
});
const itemsSchema = z.array(itemSchema).min(1).max(200);
const selectionSchema = z
  .array(z.object({ originItemId: idSchema, quantity: decimalText }))
  .min(1)
  .max(200);
const notesSchema = z.string().max(2000).optional();

/** What the document is made of: typed items, a draft quote being edited, or an origin. */
const sourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("items"), customerId: idSchema, items: itemsSchema }),
  z.object({ kind: z.literal("draft"), draftId: idSchema, customerId: idSchema, items: itemsSchema }),
  z.object({ kind: z.literal("origin"), originId: idSchema, selection: selectionSchema }),
]);

export type EditorSource = z.infer<typeof sourceSchema>;

function toEditorArticle(article: CounterArticle): EditorArticle {
  return {
    id: article.id,
    code: article.code,
    description: article.description,
    unitCode: article.unitCode,
    vatRate: article.vatRate,
    listPrice: article.price,
    stock: article.stock,
  };
}

// ---------------------------------------------------------------------------------------------
// Reads of the editor.
// ---------------------------------------------------------------------------------------------

export type CustomerSearchResult = ActionResult<{ customers: CounterCustomer[] }>;

export async function searchCustomersAction(query: string): Promise<CustomerSearchResult> {
  await requireArea("counter");
  const parsed = z.string().max(100).safeParse(query);
  if (!parsed.success) return invalidInput();
  return { ok: true, customers: await searchCounterCustomers(getDb(), parsed.data.trim(), 8) };
}

export type CustomerResult = ActionResult<{ customer: CounterCustomer }>;

export async function customerAction(customerId: number): Promise<CustomerResult> {
  await requireArea("counter");
  const id = idSchema.safeParse(customerId);
  if (!id.success) return invalidInput();
  const customer = await getCounterCustomer(getDb(), id.data);
  if (customer === null) return { ok: false, error: t("domainErrors.customer_not_found") };
  return { ok: true, customer };
}

export type ArticleSearchResult = ActionResult<{
  rows: EditorArticle[];
  exactCode: EditorArticle | null;
}>;

export async function searchArticlesAction(
  customerId: number,
  query: string,
): Promise<ArticleSearchResult> {
  await requireArea("counter");
  const id = idSchema.safeParse(customerId);
  const text = z.string().max(100).safeParse(query);
  if (!id.success || !text.success) return invalidInput();
  const result = await searchCounterArticles(getDb(), { query: text.data, customerId: id.data });
  return {
    ok: true,
    rows: result.rows.map(toEditorArticle),
    exactCode: result.exactCode === null ? null : toEditorArticle(result.exactCode),
  };
}

export type PriceArticlesResult = ActionResult<{ articles: EditorArticle[] }>;

/** The articles of the document with the prices of another customer's list. */
export async function priceArticlesAction(
  customerId: number,
  articleIds: number[],
): Promise<PriceArticlesResult> {
  await requireArea("counter");
  const id = idSchema.safeParse(customerId);
  const ids = z.array(idSchema).max(200).safeParse(articleIds);
  if (!id.success || !ids.success) return invalidInput();
  const rows = await getCounterArticles(getDb(), { articleIds: ids.data, customerId: id.data });
  return { ok: true, articles: rows.map(toEditorArticle) };
}

// ---------------------------------------------------------------------------------------------
// Draft quotes edited in the editor.
// ---------------------------------------------------------------------------------------------

type Problem = { ok: false; error: string };

/**
 * The draft the editor says it is editing must be a draft QUOTE made in the editor (no origin),
 * and must not have been sold already (a sale made from it whose draft could not be deleted:
 * `findSaleOfDraft`, DECISIONES 77). Its customer may differ from the editor's (the clerk
 * changed it; the sale and `updateDraft` use the editor's). Null when it is fine.
 */
async function checkEditableDraft(db: Db, draftId: number): Promise<Problem | null> {
  const draft = await getDocument(db, draftId);
  if (draft === null || draft.type !== "quote" || draft.status !== "draft" || draft.originId !== null) {
    return { ok: false, error: t("counter.errors.notAnEditableDraft") };
  }
  const sold = await findSaleOfDraft(db, draftId);
  if (sold !== null) {
    return { ok: false, error: t("counter.errors.draftAlreadySold", { label: documentLabel(sold) }) };
  }
  return null;
}

/**
 * A draft quote that was invoiced or delivered from the editor: the draft was the work in
 * progress of that sale (it was never handed to the customer), so once the sale exists it is
 * deleted (`deleteDraft`, the audit row keeps a copy). Called after the sale committed: a
 * failure is a warning, and the draft is still recognized as sold (`findSaleOfDraft`).
 */
async function discardSoldDraft(db: Db, draftId: number, actor: { userId: number }, warnings: string[]): Promise<boolean> {
  return afterCommit("discard draft", warnings, false, async () => {
    const draft = await getDocument(db, draftId);
    if (draft === null) return true;
    if (draft.type !== "quote" || draft.status !== "draft" || draft.originId !== null) return false;
    try {
      await deleteDraft(db, draftId, actor);
      return true;
    } catch (error) {
      // Someone issued it meanwhile: it is left alone.
      if (isDomainError(error)) return false;
      throw error;
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Quotes.
// ---------------------------------------------------------------------------------------------

const saveQuoteSchema = z.object({
  draftId: idSchema.optional(),
  customerId: idSchema,
  items: itemsSchema,
  notes: notesSchema,
  /** False: saved as a draft (no number); true: issued (numbered). */
  issue: z.boolean(),
});

export type SaveQuoteInput = z.infer<typeof saveQuoteSchema>;

export interface SavedQuote extends ShareLinks {
  id: number;
  status: "draft" | "issued";
  label: string;
  warnings: string[];
}

export type SaveQuoteResult = ActionResult<{ quote: SavedQuote }>;

/** Creates or updates a quote; `issue` numbers it (a draft is issued with `issueDocument`). */
export async function saveQuoteAction(input: SaveQuoteInput): Promise<SaveQuoteResult> {
  const user = await requireArea("counter");
  const parsed = saveQuoteSchema.safeParse(input);
  if (!parsed.success) return invalidInput();
  const form = parsed.data;
  const db = getDb();
  const actor = { userId: user.id };
  try {
    let id: number;
    let number: number | null;
    if (form.draftId !== undefined) {
      const problem = await checkEditableDraft(db, form.draftId);
      if (problem !== null) return problem;
      await updateDraft(
        db,
        { documentId: form.draftId, customerId: form.customerId, items: form.items, notes: form.notes ?? null },
        actor,
      );
      id = form.draftId;
      number = form.issue ? (await issueDocument(db, form.draftId, actor)).number : null;
    } else {
      const created = await createQuote(
        db,
        {
          customerId: form.customerId,
          items: form.items,
          notes: form.notes ?? null,
          status: form.issue ? "issued" : "draft",
        },
        actor,
      );
      id = created.id;
      number = created.number;
    }
    const warnings: string[] = [];
    revalidateAfterCommit(warnings);
    const links = await shareLinksAfterCommit(db, id, warnings);
    return {
      ok: true,
      quote: {
        id,
        status: form.issue ? "issued" : "draft",
        label: documentLabel({ type: "quote", letter: "X", pointOfSale: links.pointOfSale, number }),
        warnings,
        ...links,
      },
    };
  } catch (error) {
    return domainFailure(error);
  }
}

// ---------------------------------------------------------------------------------------------
// Invoices ("facturar", "facturar y entregar").
// ---------------------------------------------------------------------------------------------

const invoiceSchema = z
  .object({
    source: sourceSchema,
    paymentTerm: z.enum(PAYMENT_TERMS),
    cashPayments: z
      .array(
        z.object({
          method: z.enum(PAYMENT_METHODS),
          amount: decimalText,
          reference: z.string().max(200).optional(),
        }),
      )
      .max(20)
      .optional(),
    deliverNow: z.boolean(),
    isStockpile: z.boolean(),
    notes: notesSchema,
    /** Minted by the screen per cart and terms (request-slot.ts): a repeated submit returns the same invoice. */
    clientRequestId: clientRequestIdSchema,
  })
  .refine((value) => !(value.deliverNow && value.isStockpile), { path: ["deliverNow"] })
  .refine((value) => value.paymentTerm === "cash" || value.cashPayments === undefined, {
    path: ["cashPayments"],
  });

export type InvoiceInput = z.infer<typeof invoiceSchema>;

export interface InvoiceResultView extends ShareLinks {
  outcome: SaleOutcome;
  /**
   * "Facturar el remito" (`outcome.ifRejected`): the editor from the delivery note that took
   * the goods; the main action when the invoice is (or, after a retry, ends up) rejected.
   */
  invoiceDeliveryNoteHref: string | null;
  /** The editor was editing a draft quote, deleted now that the sale exists. */
  draftDiscarded: boolean;
  /** Something failed after the invoice was committed (Spanish). */
  warnings: string[];
  /** Links to what the sale created besides the invoice: its receipt and delivery notes (T21). */
  createdLinks: { label: string; href: string }[];
}

export type InvoiceResult = ActionResult<{ result: InvoiceResultView }>;

async function noteRefs(db: Db, ids: readonly number[]): Promise<NoteRef[]> {
  const refs = await getDocumentRefs(db, ids);
  return refs.map((ref) => ({ id: ref.id, pointOfSale: ref.pointOfSale, number: ref.number }));
}

/**
 * Issues an invoice (and, with `deliverNow`, its delivery note: `issueSale`). The letter, the
 * prices and the totals are the service's; ARCA's answer comes back as a state for the screen:
 * authorized, pending (retry), processing failed (retry this one) or rejected (voided). What the
 * screen says about payment and delivery is read from what is stored, never assumed.
 */
export async function invoiceAction(input: InvoiceInput): Promise<InvoiceResult> {
  const user = await requireArea("counter");
  const parsed = invoiceSchema.safeParse(input);
  if (!parsed.success) return invalidInput();
  const form = parsed.data;
  const db = getDb();
  const actor = { userId: user.id };
  const notes = form.notes?.trim() ? form.notes : null;
  const source = form.source;
  try {
    if (source.kind === "draft") {
      const problem = await checkEditableDraft(db, source.draftId);
      if (problem !== null) return problem;
    }
    if (source.kind === "origin" && form.deliverNow) {
      // Invoicing a delivery note: its goods already left, "entregar ahora" makes no sense.
      const origin = await getDocument(db, source.originId);
      if (origin?.type === "delivery_note") return invalidInput();
    }
    const clientRequestId =
      source.kind === "draft" ? draftRequestKey(source.draftId, form.clientRequestId) : form.clientRequestId;
    const common = {
      paymentTerm: form.paymentTerm,
      cashPayments:
        form.paymentTerm === "cash"
          ? (form.cashPayments?.map((line) => ({
              method: line.method,
              amount: line.amount,
              reference: line.reference ?? null,
            })) ?? null)
          : null,
      isStockpile: form.isStockpile,
      notes,
      clientRequestId,
      deliverNow: form.deliverNow,
    };
    // Set by the creating transaction: false means `clientRequestId` matched an earlier invoice.
    let createdNow = false;
    const options = {
      onCreated: async () => {
        createdNow = true;
      },
    };
    const sale =
      source.kind === "origin"
        ? await issueSale(
            db,
            getAppInvoiceAuthorizer(),
            { ...common, originId: source.originId, selection: source.selection },
            actor,
            options,
          )
        : await issueSale(
            db,
            getAppInvoiceAuthorizer(),
            { ...common, customerId: source.customerId, items: source.items },
            actor,
            options,
          );

    // Committed: from here on nothing throws.
    const warnings: string[] = [];
    const reused = sale.reused === true || !createdNow;
    const goodsLeft = sale.delivery.status === "delivered";
    // A rejected invoice whose goods did not leave: the draft stays to fix and retry.
    const sold = sale.invoice.status !== "voided" || goodsLeft;
    const draftDiscarded =
      source.kind === "draft" && sold ? await discardSoldDraft(db, source.draftId, actor, warnings) : false;
    const earlier = await afterCommit("earlier delivery notes", warnings, [] as NoteRef[], () =>
      noteRefs(db, sale.earlierDeliveryNoteIds ?? []),
    );
    // Set inside the callback below (an object, so TypeScript does not narrow it to null).
    const created: { receiptId: number | null } = { receiptId: null };
    const facts = await afterCommit("sale facts", warnings, null as StoredSaleFacts | null, async () => {
      const stored = await getSaleFacts(db, sale.invoice.id);
      created.receiptId = stored.receiptId;
      return {
        paymentTerm: stored.paymentTerm,
        receiptIssued: stored.receiptIssued,
        deliveryNotes: stored.deliveryNotes.map((ref) => ({ id: ref.id, pointOfSale: ref.pointOfSale, number: ref.number })),
      };
    });
    const outcome = saleOutcome({
      invoice: sale.invoice,
      delivery: sale.delivery,
      reused,
      deliveryUnknown: sale.deliveryUnknown === true,
      earlierDeliveryNotes: earlier,
      facts,
    });
    revalidateAfterCommit(warnings);
    const links = await shareLinksAfterCommit(db, sale.invoice.id, warnings);
    return {
      ok: true,
      result: {
        outcome,
        invoiceDeliveryNoteHref:
          outcome.ifRejected.kind === "invoice_delivery_note"
            ? editorPath({ originId: outcome.ifRejected.note.id, target: "factura" })
            : null,
        draftDiscarded,
        warnings,
        createdLinks: [
          ...(created.receiptId === null
            ? []
            : [{ label: t("counter.result.receiptLink"), href: receiptPath(created.receiptId) }]),
          ...(facts?.deliveryNotes ?? []).map((note) => ({
            label: t("counter.result.deliveryNoteLink", { label: deliveryNoteLabel(note) }),
            href: documentPath(note.id),
          })),
        ],
        ...links,
      },
    };
  } catch (error) {
    return domainFailure(error);
  }
}

// ---------------------------------------------------------------------------------------------
// Delivery notes.
// ---------------------------------------------------------------------------------------------

const deliveryNoteSchema = z.object({
  source: sourceSchema,
  notes: notesSchema,
  clientRequestId: clientRequestIdSchema,
});

export type DeliveryNoteInput = z.infer<typeof deliveryNoteSchema>;

export interface DeliveryNoteResultView extends ShareLinks {
  id: number;
  label: string;
  stockWarnings: string[];
  draftDiscarded: boolean;
  /** The same request had already issued this delivery note: nothing new, stock not moved again. */
  reused: boolean;
  warnings: string[];
}

export type DeliveryNoteResult = ActionResult<{ result: DeliveryNoteResultView }>;

/** Issues a delivery note (standalone, from an origin, or from a draft quote): stock goes out now. */
export async function deliveryNoteAction(input: DeliveryNoteInput): Promise<DeliveryNoteResult> {
  const user = await requireArea("counter");
  const parsed = deliveryNoteSchema.safeParse(input);
  if (!parsed.success) return invalidInput();
  const { source } = parsed.data;
  const notes = parsed.data.notes?.trim() ? parsed.data.notes : null;
  const db = getDb();
  const actor = { userId: user.id };
  try {
    if (source.kind === "draft") {
      const problem = await checkEditableDraft(db, source.draftId);
      if (problem !== null) return problem;
    }
    const clientRequestId =
      source.kind === "draft" ? draftRequestKey(source.draftId, parsed.data.clientRequestId) : parsed.data.clientRequestId;
    const note =
      source.kind === "origin"
        ? await issueDeliveryNote(
            db,
            { originId: source.originId, selection: source.selection, notes, clientRequestId },
            actor,
          )
        : await issueDeliveryNote(db, { customerId: source.customerId, items: source.items, notes, clientRequestId }, actor);

    // Committed: from here on nothing throws.
    const warnings: string[] = [];
    const draftDiscarded =
      source.kind === "draft" ? await discardSoldDraft(db, source.draftId, actor, warnings) : false;
    revalidateAfterCommit(warnings);
    const links = await shareLinksAfterCommit(db, note.id, warnings);
    const [ref] = await afterCommit("delivery note label", warnings, [] as NoteRef[], () => noteRefs(db, [note.id]));
    return {
      ok: true,
      result: {
        id: note.id,
        label: ref === undefined ? t("pdf.documentNames.delivery_note") : deliveryNoteLabel(ref),
        stockWarnings: stockWarningTexts(note.stockWarnings),
        draftDiscarded,
        reused: note.reused === true,
        warnings,
        ...links,
        detailHref: documentPath(note.id),
      },
    };
  } catch (error) {
    return domainFailure(error);
  }
}
