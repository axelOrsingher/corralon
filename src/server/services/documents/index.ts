// Documents service (T10): quotes, internal numbering, conversion between documents, queries.
// Rules in docs/DECISIONES.md 11, 23, 29, 30, 49, 50 and 57.
//
// This is the PUBLIC API: quotes (create / edit / issue / void), drafts made from another
// document, conversion status and queries. Documents that move balances (delivery notes,
// receipts, invoices, credit notes, stockpiles) leave draft only through their own services
// (T11, T12, T16, T17), which live in this folder and use `./internal`.

// Process-wide invoicing hooks (DECISIONES 58), registered when this index is first imported,
// so every server action, script and test that uses the service runs them on every
// authorization path.
import "./hook-registrations";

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
export { DOCUMENTS_PAGE_SIZE, getDocument, getVoidInfo, listDocuments } from "./queries";
export type {
  VoidInfo,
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
// Invoices and credit notes (T11): the authorizer is a parameter (server actions pass
// `getAppInvoiceAuthorizer()` from src/server/invoice-authorizer.ts; tests a mock).
export {
  issueFiscalDraft,
  issueInvoice,
  retryAllPending,
  retryPendingInvoice,
} from "./invoices";
export type {
  IssueDirectInvoiceInput,
  IssueFiscalDraftInput,
  IssueInvoiceFromOriginInput,
  IssueInvoiceInput,
  RetryAllResult,
} from "./invoices";
export { issueCreditNote } from "./credit-notes";
export type { IssueCreditNoteInput } from "./credit-notes";
export type {
  AuthorizedFiscalDocument,
  FiscalDocumentResult,
  FiscalType,
  InvoicingHook,
  InvoicingOptions,
} from "./fiscal";
export {
  SEQUENCE_LEASE_SECONDS,
  SEQUENCE_LEASE_WAIT_MS,
  registerInvoicingHook,
  registeredInvoicingHooks,
  resetInvoicingHooks,
  sequenceLeaseSecondsFor,
  unregisterInvoicingHook,
} from "./fiscal";
export { CLIENT_REQUEST_ID_MAX_LENGTH, CLIENT_REQUEST_ID_WINDOW_HOURS } from "./invoices";
export { getAuthorizationAttempts, listPendingAuthorizations } from "./authorizations";
export type { AuthorizationAttempt, PendingAuthorization } from "./authorizations";
// Delivery notes, stock returns and "facturar y entregar" (T12). The stock return and cash
// receipt hooks are registered process-wide (./hook-registrations) and run on every
// authorization path; `defaultInvoicingOptions()` / `defaultInvoicingHooks()` are kept as
// harmless compatibility shims.
export {
  issueDeliveryNote,
  issueDeliveryNoteDraft,
  voidDeliveryNote,
} from "./delivery-notes";
export type {
  IssueDeliveryNoteFromOriginInput,
  IssueDeliveryNoteInput,
  IssueStandaloneDeliveryNoteInput,
  IssuedDeliveryNote,
  StockWarning,
} from "./delivery-notes";
export { issueSale } from "./sales";
export type { DeliverySelectionLine, IssueSaleInput, SaleDelivery, SaleResult } from "./sales";
export {
  composeInvoicingHooks,
  defaultInvoicingHooks,
  defaultInvoicingOptions,
} from "./hooks";
export type { OnAuthorizedHook } from "./hooks";
export { stockReturnHook } from "./stock-returns";
// Receipts and current account (T16). Reads (statement, open invoices, summary, receipt list
// and detail) live in src/server/services/accounts.ts.
export {
  RECEIPT_DATE_WINDOW_DAYS,
  applyReceiptBalance,
  createReceipt,
  customerPosition,
  documentLabel,
  normalizeVoidReason,
  oldestReceiptDate,
  openInvoiceAmounts,
  openTotalsByCustomer,
  resolveReceiptDate,
  voidReceipt,
  appliedByReceiptSql,
  // Correlated SQL fragments over `documents` (outer query), for batched reads (T20 aging).
  appliedToInvoiceSql,
  creditedSql,
} from "./receipts";
export type {
  ApplyReceiptBalanceInput,
  CreateReceiptInput,
  CreatedReceipt,
  InvoiceOpenAmount,
} from "./receipts";
// Stockpiles (T17): stockpile deliveries (remito de entrega contra acopio) and what a credit
// note on a stockpile invoice can revert. A stockpile invoice is `issueInvoice` / `issueSale`
// with `isStockpile: true` (its movements are posted by the registered `stockpile` hook). Reads
// ("qué le debemos a cada cliente") live in src/server/services/stockpiles.ts.
export {
  availableStockpile,
  getStockpileCreditPreview,
  issueStockpileDelivery,
  STOCKPILE_CLIENT_REQUEST_ID_MAX_LENGTH,
  stockpileAllocation,
  stockpileHook,
  voidStockpileDelivery,
} from "./stockpiles";
export type {
  IssueStockpileDeliveryInput,
  IssuedStockpileDelivery,
  StockpileAllocation,
  StockpileCreditLine,
  StockpileDeliveryPending,
} from "./stockpiles";
