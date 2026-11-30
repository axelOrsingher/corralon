// Registrations of the process-wide invoicing hooks (DECISIONES 58). Imported for its side
// effect by the documents index, so the hooks are registered at module load of the service and
// run on EVERY authorization of an invoice or credit note: the direct answer, a retry,
// `retryAllPending` and the adoption of a lost answer during another document's
// reconciliation. Nobody has to remember to pass them.
//
// One `registerInvoicingHook(name, hook)` per business hook, in the order they must run:
// stock first, then current account, then stockpile (T17 appends its hook here).
// Registration is idempotent by name. A registered hook passed again as a per-call hook
// (`InvoicingOptions.onAuthorized`, `composeInvoicingHooks`) is skipped there.
//
// NOT here: the "deliver on authorization" hook of `issueSale` (sales.ts). It belongs to one
// call (it delivers that sale's goods only if THAT call authorizes the invoice; a later
// authorization delivers nothing, the goods already left with the pending invoice), so it
// stays a per-call `onAuthorized`.
import { cashReceiptHook } from "./cash-sales";
import { registerInvoicingHook } from "./fiscal";
import { stockReturnHook } from "./stock-returns";
import { stockpileHook } from "./stockpiles";

/** T12: a credit note with "the goods come back" -> stock `return` movements. */
registerInvoicingHook("stock_return", stockReturnHook);
/** T16: a `cash` invoice -> the receipt that pays it in full. */
registerInvoicingHook("cash_receipt", cashReceiptHook);
/** T17: a stockpile invoice -> +quantity stockpile movements; its credit note -> −quantity. */
registerInvoicingHook("stockpile", stockpileHook);
