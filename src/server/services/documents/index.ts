// Documents service (T10): quotes, internal numbering, conversion between documents, queries.
// Rules in docs/DECISIONES.md 11, 23, 29, 30, 49, 50 and 57.
//
// This is the PUBLIC API: quotes (create / edit / issue / void), drafts made from another
// document, conversion status and queries. Documents that move balances (delivery notes,
// receipts, invoices, credit notes, stockpiles) leave draft only through their own services
// (T11, T12, T16, T17), which live in this folder and use `./internal`.
export { assertWithinOriginCapacity, getConversionStatus } from "./chain";
export type { ItemConversionStatus, RemainingByTarget } from "./chain";
export { createFromOrigin } from "./conversion";
export type {
  ConversionSelectionLine,
  CreateFromOriginInput,
  CreatedFromOrigin,
} from "./conversion";
export { ITEM_DESCRIPTION_MAX_LENGTH, customerPriceList } from "./items";
export type {
  CustomerForDocument,
  DocumentItemDraft,
  PriceListRef,
  PriceSource,
  ResolvedItem,
} from "./items";
export {
  VOIDABLE_WITHOUT_MOVEMENTS,
  createQuote,
  deleteDraft,
  issueDocument,
  updateDraft,
  voidDocument,
} from "./lifecycle";
export type { CreateQuoteInput, CreatedDocument, UpdateDraftInput } from "./lifecycle";
export { DOCUMENTS_PAGE_SIZE, getDocument, listDocuments } from "./queries";
export type {
  DocumentDetail,
  DocumentItemDetail,
  DocumentListFilters,
  DocumentListResult,
  DocumentSummary,
} from "./queries";
export {
  DOCUMENT_DATE_WINDOW_DAYS,
  DOCUMENT_NOTES_MAX_LENGTH,
  resolveDocumentDate,
} from "./write";
export type { InsertedDocument } from "./write";
