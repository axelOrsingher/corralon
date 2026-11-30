import { type InvoicingOptions, isRegisteredInvoicingHook } from "./fiscal";

/** What runs inside the transaction that authorizes an invoice or credit note. */
export type OnAuthorizedHook = NonNullable<InvoicingOptions["onAuthorized"]>;

/**
 * One hook that runs `hooks` in order, in the same transaction (a throw stops the rest and rolls
 * the authorization back). `undefined` entries are skipped, so optional hooks compose directly.
 * Hooks registered process-wide (`registerInvoicingHook`, ./hook-registrations) are skipped
 * too: they already run on every authorization and must not run twice.
 */
export function composeInvoicingHooks(
  ...hooks: readonly (OnAuthorizedHook | undefined)[]
): OnAuthorizedHook {
  const list = hooks.filter((hook): hook is OnAuthorizedHook => hook !== undefined);
  return async (tx, document, actor) => {
    for (const hook of list) {
      if (!isRegisteredInvoicingHook(hook)) await hook(tx, document, actor);
    }
  };
}

/**
 * Compatibility shim. The business hooks (T12 `stockReturnHook`, T16 `cashReceiptHook`, T17
 * stockpile) are REGISTERED once in ./hook-registrations and run on every authorization path
 * (direct, retry, retryAll, adoption) without being passed (DECISIONES 58), so this composes
 * nothing: passing it is harmless.
 */
export function defaultInvoicingHooks(): OnAuthorizedHook {
  return composeInvoicingHooks();
}

/** Compatibility shim: `options` as given (the business hooks are registered, see above). */
export function defaultInvoicingOptions(options: Omit<InvoicingOptions, "onAuthorized"> = {}): InvoicingOptions {
  return { ...options };
}
