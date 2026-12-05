import { asc, eq, inArray } from "drizzle-orm";

import {
  CONVERSION_TARGETS,
  type ChainItem,
  ConversionChain,
  type ConversionTarget,
  assertConversion,
  isConversionAllowed,
} from "@/domain/document-conversion";
import { DomainError } from "@/domain/errors";
import { type Decimal, ZERO, formatQuantity, toDecimal, toQuantityString } from "@/domain/money";
import { articles, documentItems, documents } from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { findRootDocumentId, lockChain, lockDocument } from "./write";

/**
 * Every item of every document of the chain that starts at `rootId` (the root and all its
 * descendants through `origin_id`), ready for `ConversionChain`. Reads only: lock the root
 * first (`lockChain`) when the result decides a write.
 */
export async function loadChain(
  tx: Db,
  rootId: number,
  options: { excludeDocumentId?: number } = {},
): Promise<ConversionChain> {
  const docs = new Map<
    number,
    {
      type: ChainItem["documentType"];
      status: ChainItem["documentStatus"];
      returnsGoods: boolean;
      isStockpile: boolean;
    }
  >();
  let frontier = [rootId];
  const [root] = await tx
    .select({
      id: documents.id,
      type: documents.type,
      status: documents.status,
      returnsGoods: documents.returnsGoods,
      isStockpile: documents.isStockpile,
    })
    .from(documents)
    .where(eq(documents.id, rootId));
  if (root === undefined) throw new DomainError("document_not_found");
  docs.set(root.id, root);
  while (frontier.length > 0) {
    const children = await tx
      .select({
        id: documents.id,
        type: documents.type,
        status: documents.status,
        returnsGoods: documents.returnsGoods,
        isStockpile: documents.isStockpile,
      })
      .from(documents)
      .where(inArray(documents.originId, frontier));
    frontier = [];
    for (const child of children) {
      if (docs.has(child.id)) continue;
      docs.set(child.id, child);
      frontier.push(child.id);
    }
  }

  const rows = await tx
    .select({
      id: documentItems.id,
      originItemId: documentItems.originItemId,
      documentId: documentItems.documentId,
      quantity: documentItems.quantity,
    })
    .from(documentItems)
    .where(inArray(documentItems.documentId, [...docs.keys()]));

  const items: ChainItem[] = rows.map((row) => {
    const doc = docs.get(row.documentId)!;
    return {
      ...row,
      documentType: doc.type,
      documentStatus: doc.status,
      // Credit notes marked "the goods come back" (only credit notes can have it).
      returnsGoods: doc.returnsGoods,
      // T17: stockpile invoices leave through the stockpile pool, not through the chain.
      isStockpile: doc.isStockpile,
    };
  });
  return new ConversionChain(items, options);
}

/** Per target, what is left; `0.000` when the document cannot be converted into it. */
export type RemainingByTarget = Record<ConversionTarget, string>;

/** One item of a document with what the documents below it already hold. */
export interface ItemConversionStatus {
  itemId: number;
  originItemId: number | null;
  articleId: number;
  articleCode: string;
  description: string;
  /** All quantities as `numeric(14,3)` strings. */
  quantity: string;
  /**
   * Invoiced minus credited (see `ConvertedTotals`); a delivery note made from an invoice shows
   * what that invoice still bills of it: its quantity under a live, uncredited invoice, less
   * after a credit note without return (`ConversionChain.invoicedOf`, DECISIONES 87).
   */
  invoiced: string;
  credited: string;
  /** Credited with the goods coming back (credit notes with `returns_goods`). */
  returned: string;
  /**
   * What of this item already left the yard, GROSS (returns are in `returned`, not subtracted),
   * never negative: delivery notes below it, or through its ancestors (an invoice made from a
   * delivery note, a quote delivered directly), capped at `quantity`
   * (`ConversionChain.deliveredOf`).
   */
  delivered: string;
  remaining: RemainingByTarget;
}

/**
 * Per item of a document: what was invoiced, credited and delivered below it, in the whole
 * chain (quote -> invoice -> delivery note counts as delivered for the quote), and what is
 * left per target type (`ConversionChain.remaining`: the minimum over the item and its
 * ancestors). Computed every time, nothing stored. Only documents that exist for the customer
 * count: drafts and voided ones do not. Throws `document_not_found`.
 */
export async function getConversionStatus(
  db: Db,
  documentId: number,
): Promise<ItemConversionStatus[]> {
  const [document] = await db
    .select({ id: documents.id, type: documents.type, status: documents.status })
    .from(documents)
    .where(eq(documents.id, documentId));
  if (document === undefined) throw new DomainError("document_not_found");

  const items = await db
    .select({
      id: documentItems.id,
      originItemId: documentItems.originItemId,
      articleId: documentItems.articleId,
      quantity: documentItems.quantity,
      description: documentItems.description,
      articleCode: articles.code,
    })
    .from(documentItems)
    .innerJoin(articles, eq(articles.id, documentItems.articleId))
    .where(eq(documentItems.documentId, documentId))
    .orderBy(asc(documentItems.id));

  const chain = await loadChain(db, await findRootDocumentId(db, documentId));
  return items.map((item) => {
    const totals = chain.totals(item.id);
    const remaining = Object.fromEntries(
      CONVERSION_TARGETS.map((target) => [
        target,
        toQuantityString(
          isConversionAllowed(document.type, document.status, target)
            ? chain.remaining(item.id, target)
            : ZERO,
        ),
      ]),
    ) as RemainingByTarget;
    return {
      itemId: item.id,
      originItemId: item.originItemId,
      articleId: item.articleId,
      articleCode: item.articleCode,
      description: item.description,
      quantity: toQuantityString(item.quantity),
      invoiced: toQuantityString(chain.invoicedOf(item.id)),
      credited: toQuantityString(totals.credited),
      returned: toQuantityString(totals.returned),
      delivered: toQuantityString(chain.deliveredOf(item.id)),
      remaining,
    };
  });
}

/**
 * Re-checks a document made from another one against what is still left of its origin
 * (excluding the document itself), with the chain root locked:
 *
 * - the origin can still be converted into this type (`invalid_conversion`, e.g. it was voided
 *   after the draft was made; `document_type_not_available`);
 * - every item comes from an item of the origin (`conversion_item_not_found`);
 * - per origin item, the sum of this document's quantities is at most what is left
 *   (`conversion_quantity_exceeded`).
 *
 * A document without origin passes. Must run inside the transaction that changes the status,
 * before changing it: `issueDocument` / `issueDraft` call it, and **T11 must call it when a
 * fiscal draft moves to `pending_cae` or `authorized`** (T12 / T17 too if they issue a draft).
 */
export async function assertWithinOriginCapacity(tx: Db, documentId: number): Promise<void> {
  const { root, document } = await lockChain(tx, documentId);
  if (document.originId === null) return;
  const origin =
    document.originId === root.id ? root : await lockDocument(tx, document.originId);
  assertConversion(origin.type, origin.status, document.type);

  const items = await tx
    .select({
      originItemId: documentItems.originItemId,
      quantity: documentItems.quantity,
      articleCode: articles.code,
    })
    .from(documentItems)
    .innerJoin(articles, eq(articles.id, documentItems.articleId))
    .where(eq(documentItems.documentId, document.id))
    .orderBy(asc(documentItems.id));

  const chain = await loadChain(tx, root.id, { excludeDocumentId: document.id });
  const requested = new Map<number, { total: Decimal; code: string }>();
  for (const item of items) {
    if (item.originItemId === null) throw new DomainError("derived_document_item_locked");
    const entry = requested.get(item.originItemId) ?? { total: ZERO, code: item.articleCode };
    entry.total = entry.total.plus(toDecimal(item.quantity));
    requested.set(item.originItemId, entry);
  }
  for (const [originItemId, { total, code }] of requested) {
    assertOriginItem(chain, originItemId, origin.id);
    const left = chain.remaining(originItemId, document.type);
    if (total.greaterThan(left)) {
      throw new DomainError("conversion_quantity_exceeded", { code, remaining: formatQuantity(left) });
    }
  }
}

/** Throws `conversion_item_not_found` unless `itemId` is an item of document `originId`. */
export function assertOriginItem(chain: ConversionChain, itemId: number, originId: number): void {
  if (!chain.has(itemId) || chain.item(itemId).documentId !== originId) {
    throw new DomainError("conversion_item_not_found");
  }
}
