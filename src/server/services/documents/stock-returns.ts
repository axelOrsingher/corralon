import { asc, eq } from "drizzle-orm";

import { DomainError } from "@/domain/errors";
import { articles, documentItems, stockMovements } from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { loadChain } from "./chain";
import type { OnAuthorizedHook } from "./hooks";
import { findRootDocumentId } from "./write";

// Goods that come back with a credit note (T12, DECISIONES 10 and 64).

/**
 * Throws when, in the chain of `documentId`, more goods came back (credit notes with
 * `returns_goods`, `pending_cae` or `authorized`) than were delivered (issued delivery notes):
 * `delivered` of a ROOT item of the chain is the whole chain's deliveries of that line minus its
 * returns, wherever they hang (quote -> delivery note and quote -> invoice -> credit note are two
 * branches of the same line), so it must never be negative. Called with the chain root locked,
 * after the write it checks: a credit note that returns goods (`returns_exceed_delivered`) and a
 * delivery note being voided (`delivery_note_has_returns`).
 */
export async function assertReturnsWithinDeliveries(
  tx: Db,
  documentId: number,
  code: "returns_exceed_delivered" | "delivery_note_has_returns",
): Promise<void> {
  const rootId = await findRootDocumentId(tx, documentId);
  const chain = await loadChain(tx, rootId);
  const rootItems = await tx
    .select({ id: documentItems.id, articleCode: articles.code })
    .from(documentItems)
    .innerJoin(articles, eq(articles.id, documentItems.articleId))
    .where(eq(documentItems.documentId, rootId))
    .orderBy(asc(documentItems.id));
  for (const item of rootItems) {
    if (chain.totals(item.id).delivered.isNegative()) {
      throw new DomainError(code, { code: item.articleCode });
    }
  }
}

/**
 * `onAuthorized` hook: a credit note marked "the goods come back" puts them back in stock when
 * it is AUTHORIZED, one `return` movement (positive) per item, in the authorizing transaction.
 * It runs on every authorization path (the direct answer, a retry, the adoption of a lost
 * answer) as long as the caller passes the hooks (`defaultInvoicingHooks()`); a document is
 * authorized once, so the movement is written once.
 */
export const stockReturnHook: OnAuthorizedHook = async (tx, document) => {
  if (document.type !== "credit_note" || !document.returnsGoods) return;
  const items = await tx
    .select({ articleId: documentItems.articleId, quantity: documentItems.quantity })
    .from(documentItems)
    .where(eq(documentItems.documentId, document.id))
    .orderBy(asc(documentItems.id));
  if (items.length === 0) return;
  await tx.insert(stockMovements).values(
    items.map((item) => ({
      articleId: item.articleId,
      quantity: item.quantity,
      documentId: document.id,
      reason: "return" as const,
    })),
  );
};
