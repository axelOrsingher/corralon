import type { TranslationKey } from "@/i18n/es";

/**
 * Keyboard shortcuts of the document detail (T21), the same keys as the editor where the action
 * is the same: F4 facturar, F8 remito; Alt+N nota de crédito; F1 or ? help. The keys the editor
 * avoids (F3/F5/F6/F7/F11/F12, Alt+D/E/F/B/H/S/T/V: browser) are avoided here too.
 */
export type DetailCommand = "invoice" | "delivery_note" | "credit_note" | "help";

export const DETAIL_SHORTCUTS = {
  invoice: "F4",
  delivery_note: "F8",
  credit_note: "Alt+N",
  help: "F1",
} as const satisfies Record<DetailCommand, string>;

export const DETAIL_SHORTCUT_HELP: readonly { keys: string; text: TranslationKey }[] = [
  { keys: "F4", text: "documents.shortcuts.invoice" },
  { keys: "F8", text: "documents.shortcuts.deliveryNote" },
  { keys: "Alt+N", text: "documents.shortcuts.creditNote" },
  { keys: "F1 / ?", text: "documents.shortcuts.help" },
];

interface KeyInput {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

/** The detail command of a key press, or null. `?` only counts outside text fields. */
export function detailCommandFor(event: KeyInput, typing: boolean): DetailCommand | null {
  if (event.ctrlKey || event.metaKey) return null;
  if (event.altKey) {
    if (event.shiftKey) return null;
    return event.key.toLowerCase() === "n" ? "credit_note" : null;
  }
  switch (event.key) {
    case "F4":
      return "invoice";
    case "F8":
      return "delivery_note";
    case "F1":
      return "help";
    case "?":
      return typing ? null : "help";
    default:
      return null;
  }
}
