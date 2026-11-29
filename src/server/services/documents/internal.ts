// Internal API of the documents service, for the type-specific services that live in this
// same folder (T11 invoices / credit notes, T12 delivery notes, T16 receipts, T17 stockpiles).
// They write movements (stock, current account, stockpile) in the same transaction as the
// document, so they get the low-level writes and the `movementsWrittenByCaller` capability.
// ESLint forbids importing this module from outside src/server/services/documents.
export {
  type ConvertDocumentInput,
  buildItemsFromOrigin,
  convertDocument,
} from "./conversion";
export { loadChain } from "./chain";
export { loadCustomer, resolveItems } from "./items";
export { issueDraft, markVoided } from "./lifecycle";
export { nextInternalNumber } from "./numbering";
export {
  type DocumentRow,
  type InsertDocumentOptions,
  type ItemsParent,
  type LockedChain,
  type MovementsOwner,
  type MovementsWrittenByCaller,
  type NewDocument,
  DOCUMENT_ENTITY,
  assertMovementsCapability,
  auditItems,
  findRootDocumentId,
  insertDocument,
  letterFor,
  lockChain,
  lockDocument,
  movementsWrittenByCaller,
  normalizeNotes,
} from "./write";
