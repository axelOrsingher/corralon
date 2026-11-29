import { sql } from "drizzle-orm";

import { type DocumentLetter, type DocumentType, isFiscalDocumentType } from "@/domain/types";
import { documentSequences } from "@/server/db/schema";
import type { Db } from "@/server/db/types";

export interface SequenceKey {
  type: DocumentType;
  letter: DocumentLetter;
  pointOfSale: number;
}

/**
 * Next internal number for (type, letter, point of sale): quotes, orders, delivery notes,
 * receipts (DECISIONES 11 and 23). Invoices and credit / debit notes are numbered by the
 * InvoiceAuthorizer and never come here.
 *
 * Must run inside the transaction that inserts the document. The upsert takes a row lock on
 * the counter that is held until that transaction ends: a concurrent caller waits and then
 * reads the committed value, so numbers are never repeated; a rollback undoes the increment
 * together with the document, so it leaves no gap. The first call for a key creates the row
 * with 1 (two concurrent first calls are serialized by the primary key and ON CONFLICT).
 */
export async function nextInternalNumber(tx: Db, key: SequenceKey): Promise<number> {
  if (isFiscalDocumentType(key.type)) {
    throw new Error(`${key.type} is numbered by the InvoiceAuthorizer, not by document_sequences`);
  }
  const [row] = await tx
    .insert(documentSequences)
    .values({ type: key.type, letter: key.letter, pointOfSale: key.pointOfSale, lastNumber: 1 })
    .onConflictDoUpdate({
      target: [documentSequences.type, documentSequences.letter, documentSequences.pointOfSale],
      set: { lastNumber: sql`${documentSequences.lastNumber} + 1` },
    })
    .returning({ lastNumber: documentSequences.lastNumber });
  if (row === undefined) throw new Error("document_sequences upsert returned no row");
  return row.lastNumber;
}
