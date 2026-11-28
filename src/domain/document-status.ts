import { DomainError } from "./errors";
import { type DocumentStatus, type DocumentType, isFiscalDocumentType } from "./types";

/**
 * Document state machine (DECISIONES 30).
 *
 * Non-fiscal (quote, order, delivery_note, receipt):
 *   draft -> issued | voided,  issued -> voided
 *
 * Fiscal (invoice, credit_note, debit_note):
 *   draft -> pending_cae | authorized | voided
 *   pending_cae -> authorized | voided   (voided = ARCA explicitly rejected it; it never had
 *                                         a CAE. A timeout is NOT a rejection: query ARCA first.)
 *   authorized -> (nothing): an invoice or debit note is reverted with a credit note (a credit
 *                 note with a debit note) and keeps its status.
 *
 * Only drafts can be edited or deleted.
 */

type TransitionMap = Readonly<Record<DocumentStatus, readonly DocumentStatus[]>>;

const NON_FISCAL_TRANSITIONS: TransitionMap = {
  draft: ["issued", "voided"],
  issued: ["voided"],
  pending_cae: [],
  authorized: [],
  voided: [],
};

const FISCAL_TRANSITIONS: TransitionMap = {
  draft: ["pending_cae", "authorized", "voided"],
  issued: [],
  pending_cae: ["authorized", "voided"],
  authorized: [],
  voided: [],
};

export function allowedTransitions(
  type: DocumentType,
  from: DocumentStatus,
): readonly DocumentStatus[] {
  return (isFiscalDocumentType(type) ? FISCAL_TRANSITIONS : NON_FISCAL_TRANSITIONS)[from];
}

export function canTransition(
  type: DocumentType,
  from: DocumentStatus,
  to: DocumentStatus,
): boolean {
  return allowedTransitions(type, from).includes(to);
}

/**
 * True for an authorized invoice or debit note: the only way to revert it is a credit note.
 * An authorized credit note is not reverted with another credit note (that takes a debit
 * note), and non-fiscal documents are never `authorized`.
 */
export function requiresCreditNoteToVoid(type: DocumentType, status: DocumentStatus): boolean {
  return status === "authorized" && (type === "invoice" || type === "debit_note");
}

/**
 * Throws when the transition is not allowed. Trying to void an authorized invoice or debit
 * note throws `authorized_document_requires_credit_note`; any other invalid transition
 * (including voiding an authorized credit note) throws `invalid_status_transition`.
 *
 * `pending_cae -> voided` is allowed here but the caller may only take it after an explicit
 * ARCA rejection; after a timeout it must first ask ARCA whether the document was authorized
 * (DECISIONES 30).
 */
export function assertTransition(
  type: DocumentType,
  from: DocumentStatus,
  to: DocumentStatus,
): void {
  if (canTransition(type, from, to)) return;
  if (to === "voided" && requiresCreditNoteToVoid(type, from)) {
    throw new DomainError("authorized_document_requires_credit_note");
  }
  throw new DomainError("invalid_status_transition", { type, from, to });
}

/**
 * True when the document's content (header, items, amounts) can no longer be changed
 * and the row can no longer be deleted. Only drafts are mutable: an issued document was
 * already handed to the customer, a pending_cae one was already sent to ARCA (the retry
 * must send the same data) and an authorized one is a fiscal record.
 */
export function isImmutable(status: DocumentStatus): boolean {
  return status !== "draft";
}

/**
 * Throws when the document cannot be edited or deleted: `authorized_document_requires_credit_note`
 * for an authorized invoice or debit note, `document_not_editable` for anything else.
 */
export function assertMutable(type: DocumentType, status: DocumentStatus): void {
  if (!isImmutable(status)) return;
  if (requiresCreditNoteToVoid(type, status)) {
    throw new DomainError("authorized_document_requires_credit_note");
  }
  throw new DomainError("document_not_editable");
}
