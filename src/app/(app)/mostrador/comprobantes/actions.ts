"use server";

import { z } from "zod";

import { type FiscalOutcome, fiscalOutcome, stockWarningTexts } from "@/components/documents/outcomes";
import { isDomainError } from "@/domain/errors";
import type { VatBreakdownLine } from "@/domain/totals";
import { t } from "@/i18n/es";
import { type ActionResult, domainFailure } from "@/lib/action-result";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getAppInvoiceAuthorizer } from "@/server/invoice-authorizer";
import { previewCreditNote } from "@/server/services/counter";
import {
  deleteDraft,
  getDocument,
  issueCreditNote,
  issueDeliveryNoteDraft,
  issueDocument,
  retryAllPending,
  retryPendingInvoice,
  voidDeliveryNote,
  voidDocument,
} from "@/server/services/documents";

import {
  clientRequestIdSchema,
  idSchema,
  invalidInput,
  revalidateAfterCommit,
  shareLinksAfterCommit,
} from "./action-helpers";
import type { ShareLinks } from "./share";

// Actions of the document list and detail (T14). Every one checks the role first and is
// re-validated by its service (state machine, capacity of the chain, ARCA contract).

export type FiscalActionResult = ActionResult<{
  outcome: FiscalOutcome;
  links: ShareLinks;
  /** Something failed after the document was committed (Spanish). */
  warnings: string[];
}>;

/** "Reintentar ahora" for a pending-CAE invoice or credit note. */
export async function retryPendingAction(documentId: number): Promise<FiscalActionResult> {
  const user = await requireArea("counter");
  const id = idSchema.safeParse(documentId);
  if (!id.success) return invalidInput();
  const db = getDb();
  let result;
  try {
    result = await retryPendingInvoice(db, getAppInvoiceAuthorizer(), id.data, { userId: user.id });
  } catch (error) {
    if (isDomainError(error)) return domainFailure(error);
    // Our side failed after the document was saved (DECISIONES 58): it stays pending.
    console.error("retryPendingAction", error);
    return { ok: false, error: t("arca.processingFailed") };
  }
  const warnings: string[] = [];
  revalidateAfterCommit(warnings);
  const links = await shareLinksAfterCommit(db, id.data, warnings);
  return { ok: true, outcome: fiscalOutcome(result), links, warnings };
}

export type RetryAllActionResult = ActionResult<{
  total: number;
  authorized: number;
  pending: number;
  rejected: number;
  failed: number;
}>;

/** "Reintentar todos": every pending-CAE document, oldest first. */
export async function retryAllPendingAction(): Promise<RetryAllActionResult> {
  const user = await requireArea("counter");
  let results: Awaited<ReturnType<typeof retryAllPending>>;
  try {
    results = await retryAllPending(getDb(), getAppInvoiceAuthorizer(), { userId: user.id });
  } catch (error) {
    if (isDomainError(error)) return domainFailure(error);
    console.error("retryAllPendingAction", error);
    return { ok: false, error: t("arca.processingFailed") };
  }
  revalidateAfterCommit([]);
  const count = (predicate: (result: (typeof results)[number]) => boolean) =>
    results.filter(predicate).length;
  return {
    ok: true,
    total: results.length,
    authorized: count((r) => r.ok && r.result.status === "authorized"),
    rejected: count((r) => r.ok && r.result.status === "voided"),
    pending: count((r) => r.ok && r.result.status === "pending_cae"),
    failed: count((r) => !r.ok),
  };
}

export type SimpleActionResult = ActionResult;

/** Issues a draft: a quote gets its number; a delivery note also takes the goods out of stock. */
export async function issueDraftAction(documentId: number): Promise<ActionResult<{ stockWarnings: string[] }>> {
  const user = await requireArea("counter");
  const id = idSchema.safeParse(documentId);
  if (!id.success) return invalidInput();
  const db = getDb();
  try {
    const document = await getDocument(db, id.data);
    if (document === null) return { ok: false, error: t("domainErrors.document_not_found") };
    let stockWarnings: string[] = [];
    if (document.type === "delivery_note") {
      const note = await issueDeliveryNoteDraft(db, id.data, { userId: user.id });
      stockWarnings = stockWarningTexts(note.stockWarnings);
    } else {
      // Quotes; any other type is refused by the service (it has movements of its own).
      await issueDocument(db, id.data, { userId: user.id });
    }
    revalidateAfterCommit([]);
    return { ok: true, stockWarnings };
  } catch (error) {
    return domainFailure(error);
  }
}

/** Voids a quote (draft or issued) with a reason (required, kept in the audit). Nothing is deleted. */
export async function voidQuoteAction(documentId: number, reason: string): Promise<SimpleActionResult> {
  const user = await requireArea("counter");
  const id = idSchema.safeParse(documentId);
  const text = z.string().max(2000).safeParse(reason);
  if (!id.success || !text.success) return invalidInput();
  const db = getDb();
  try {
    const document = await getDocument(db, id.data);
    if (document === null || document.type !== "quote") {
      return { ok: false, error: t("documents.errors.onlyQuotes") };
    }
    await voidDocument(db, id.data, { userId: user.id }, text.data);
    revalidateAfterCommit([]);
    return { ok: true };
  } catch (error) {
    return domainFailure(error);
  }
}

/** Deletes a draft (any type; only drafts, the service and the database refuse anything else). */
export async function deleteDraftAction(documentId: number): Promise<SimpleActionResult> {
  const user = await requireArea("counter");
  const id = idSchema.safeParse(documentId);
  if (!id.success) return invalidInput();
  try {
    await deleteDraft(getDb(), id.data, { userId: user.id });
    revalidateAfterCommit([]);
    return { ok: true };
  } catch (error) {
    return domainFailure(error);
  }
}

/** Voids a delivery note with a reason: the goods come back to stock. */
export async function voidDeliveryNoteAction(documentId: number, reason: string): Promise<SimpleActionResult> {
  const user = await requireArea("counter");
  const id = idSchema.safeParse(documentId);
  const text = z.string().max(2000).safeParse(reason);
  if (!id.success || !text.success) return invalidInput();
  try {
    await voidDeliveryNote(getDb(), id.data, { userId: user.id }, text.data);
    revalidateAfterCommit([]);
    return { ok: true };
  } catch (error) {
    return domainFailure(error);
  }
}

const selectionSchema = z
  .array(z.object({ originItemId: idSchema, quantity: z.string().trim().min(1).max(24) }))
  .min(1)
  .max(200)
  .optional();

const creditPreviewSchema = z.object({
  invoiceId: idSchema,
  /** Omitted = everything that can be credited now (the whole credit note). */
  selection: selectionSchema,
});

export type CreditNotePreviewInput = z.infer<typeof creditPreviewSchema>;

export type CreditNotePreviewResult = ActionResult<{
  netAmount: string;
  vatBreakdown: VatBreakdownLine[];
  total: string;
}>;

/** What a credit note would credit for this selection (net, VAT, total), computed by the server. */
export async function creditNotePreviewAction(input: CreditNotePreviewInput): Promise<CreditNotePreviewResult> {
  await requireArea("counter");
  const parsed = creditPreviewSchema.safeParse(input);
  if (!parsed.success) return invalidInput();
  try {
    const preview = await previewCreditNote(getDb(), parsed.data);
    return {
      ok: true,
      netAmount: preview.totals.netAmount,
      vatBreakdown: preview.totals.vatBreakdown,
      total: preview.totals.total,
    };
  } catch (error) {
    return domainFailure(error);
  }
}

const creditNoteSchema = z.object({
  invoiceId: idSchema,
  /** Omitted = everything not credited yet (the whole invoice). */
  selection: selectionSchema,
  returnsGoods: z.boolean(),
  reason: z.string().trim().min(1).max(1000),
  /** Minted by the dialog per selection (request-slot.ts): a repeated submit returns the same note. */
  clientRequestId: clientRequestIdSchema,
});

export type CreditNoteInput = z.infer<typeof creditNoteSchema>;

export type CreditNoteActionResult = ActionResult<{
  outcome: FiscalOutcome;
  links: ShareLinks;
  /** The same request had already issued this credit note: nothing new. */
  reused: boolean;
  warnings: string[];
}>;

/** Issues a credit note over an authorized invoice (total or partial, maybe returning goods). */
export async function creditNoteAction(input: CreditNoteInput): Promise<CreditNoteActionResult> {
  const user = await requireArea("counter");
  const parsed = creditNoteSchema.safeParse(input);
  if (!parsed.success) {
    const reasonMissing = parsed.error.issues.some((issue) => issue.path[0] === "reason");
    return { ok: false, error: reasonMissing ? t("documents.creditNote.reasonRequired") : t("counter.errors.invalidInput") };
  }
  const db = getDb();
  let createdNow = false;
  let result;
  try {
    result = await issueCreditNote(
      db,
      getAppInvoiceAuthorizer(),
      {
        invoiceId: parsed.data.invoiceId,
        selection: parsed.data.selection,
        returnsGoods: parsed.data.returnsGoods,
        notes: parsed.data.reason,
        clientRequestId: parsed.data.clientRequestId,
      },
      { userId: user.id },
      {
        onCreated: async () => {
          createdNow = true;
        },
      },
    );
  } catch (error) {
    return domainFailure(error);
  }
  // Committed: from here on nothing throws.
  const warnings: string[] = [];
  revalidateAfterCommit(warnings);
  const links = await shareLinksAfterCommit(db, result.id, warnings);
  return { ok: true, outcome: fiscalOutcome(result), links, reused: !createdNow, warnings };
}
