import { toDecimal } from "@/domain/money";

import { type EditorLine, formatQuantityText } from "./editor-state";

/** One item of the origin document, as `getDocument` returns it (only what the editor needs). */
export interface OriginItemForEditor {
  id: number;
  articleId: number;
  articleCode: string;
  description: string;
  unitCode: string;
  vatRate: string;
  unitPrice: string;
  discountPct: string;
}

/**
 * The editor lines of a conversion (`/mostrador/nuevo?desde=`): one per origin item with
 * something left for the target, pre-filled with what is left. An empty result is NOT an
 * error page: the editor renders it as "nothing left" only while it has no result of its own,
 * so the success screen of a conversion that took everything survives the re-render that
 * follows the action (T21, bug 1).
 */
export function originEditorLines(
  items: readonly OriginItemForEditor[],
  remainingOf: (itemId: number) => string,
  stockOf: (articleId: number) => string,
): Omit<EditorLine, "key">[] {
  const lines: Omit<EditorLine, "key">[] = [];
  for (const item of items) {
    const remaining = remainingOf(item.id);
    if (!toDecimal(remaining).greaterThan(0)) continue;
    lines.push({
      article: {
        id: item.articleId,
        code: item.articleCode,
        description: item.description,
        unitCode: item.unitCode,
        vatRate: item.vatRate,
        listPrice: item.unitPrice,
        stock: stockOf(item.articleId),
      },
      quantityText: formatQuantityText(toDecimal(remaining)),
      discountText: "",
      priceText: null,
      origin: {
        itemId: item.id,
        unitPrice: item.unitPrice,
        discountPct: item.discountPct,
        description: item.description,
        maxQuantity: remaining,
      },
    });
  }
  return lines;
}

/**
 * What the editor shows with no result yet: the cart, or "nothing left" for a conversion whose
 * origin is used up (and whose cart is empty). After a result the result screen always wins.
 */
export function editorScreen(input: {
  hasResult: boolean;
  mode: "free" | "origin";
  initialLines: number;
  cartLines: number;
}): "result" | "nothing_left" | "editor" {
  if (input.hasResult) return "result";
  if (input.mode === "origin" && input.initialLines === 0 && input.cartLines === 0) return "nothing_left";
  return "editor";
}
