import { type ChainItem, type ConversionChain, allocateInvoiceable } from "./document-conversion";
import { ZERO } from "./money";

// Invariants of a conversion chain, shared by the domain property test and the service property
// test (DECISIONES 87). Test support only: production code never imports this file.

const live = (item: ChainItem) =>
  item.documentStatus === "authorized" || item.documentStatus === "pending_cae";

const num = (value: { toFixed(places: number): string }) => Number(value.toFixed(3));

/** Items of the subtree of `rootId` (the root included). */
export function subtreeOf(chain: ConversionChain, rootId: number): ChainItem[] {
  return chain.items().filter((item) => chain.ancestors(item.id).some((node) => node.id === rootId));
}

/**
 * Known limit (DECISIONES 87): the service checks returns only against the deliveries of the whole
 * line (`returns_exceed_delivered`), so goods delivered by a delivery note of a quote can be
 * returned with a credit note of ANOTHER invoice of that quote while that delivery note is (or
 * gets) invoiced too; the chain does not record which delivery came back (same with the invoices
 * of a VOIDED delivery note). True when every return fits: what an invoice made from a quote (or
 * from a voided delivery note) returns beyond its own deliveries fits in what the delivery notes
 * made directly from that origin delivered and nobody billed. The billing invariant of
 * `chainViolations` only holds for chains where this is true.
 */
export function returnsAttributable(chain: ConversionChain): boolean {
  const excess = new Map<number, number>();
  for (const item of chain.items()) {
    if (item.documentType !== "invoice" || !live(item) || item.originItemId === null) continue;
    const parent = chain.item(item.originItemId);
    if (parent.documentType === "delivery_note" && parent.documentStatus === "issued") continue;
    const totals = chain.totals(item.id);
    const over = num(totals.returned.minus(totals.deliveries));
    if (over > 0) excess.set(parent.id, (excess.get(parent.id) ?? 0) + over);
  }
  for (const [parentId, over] of excess) {
    let free = 0;
    for (const item of chain.items()) {
      if (item.originItemId !== parentId || item.documentType !== "delivery_note") continue;
      if (item.documentStatus !== "issued") continue;
      const totals = chain.totals(item.id);
      free += Math.max(0, Number(item.quantity) - Math.max(0, num(totals.invoiced)) - num(totals.returned));
    }
    if (over > free + 1e-9) return false;
  }
  return true;
}

/**
 * Broken invariants of the chain that starts at root item `rootId` (empty when all hold):
 *
 * - goods out (deliveries - returns) between 0 and the root quantity;
 * - billed (invoices - credit notes) at most the root quantity minus what came back;
 * - when `returnsAttributable`: everything billed (but stockpiles) is out already or can still be
 *   delivered by some live invoice (an upper bound: invoices sharing a quote can list the same
 *   goods), i.e. no path authorizes an invoice for goods that can never be delivered;
 * - per issued delivery note, what it shows as billed plus what it can still bill is at most its
 *   quantity;
 * - `allocateInvoiceable` (newest delivery note first) gives the first line with something left
 *   exactly its `remaining`, and no line more than its `remaining`.
 */
export function chainViolations(chain: ConversionChain, rootId: number): string[] {
  const violations: string[] = [];
  const root = chain.item(rootId);
  const rootQty = Number(root.quantity);
  const totals = chain.totals(rootId);
  const out = num(totals.delivered);
  if (out < -1e-9) violations.push(`out ${out} < 0`);
  if (out > rootQty + 1e-9) violations.push(`out ${out} > root ${rootQty}`);
  const billed = num(totals.invoiced);
  const returned = num(totals.returned);
  if (billed > rootQty - returned + 1e-9) {
    violations.push(`billed ${billed} > root ${rootQty} - returned ${returned}`);
  }

  const items = subtreeOf(chain, rootId);
  if (returnsAttributable(chain)) {
    let deliverable = 0;
    for (const item of items) {
      if (item.documentType !== "invoice" || !live(item) || item.isStockpile) continue;
      deliverable += num(chain.remaining(item.id, "delivery_note"));
    }
    const billedToDeliver = billed - num(totals.stockpiled);
    if (billedToDeliver > out + deliverable + 1e-9) {
      violations.push(`billed ${billedToDeliver} > out ${out} + deliverable ${deliverable}`);
    }
  }

  const notes = items
    .filter((item) => item.documentType === "delivery_note" && item.documentStatus === "issued" && !item.isStockpile)
    .sort((a, b) => b.documentId - a.documentId || b.id - a.id);
  for (const note of notes) {
    const shown = num(chain.invoicedOf(note.id)) + num(chain.remaining(note.id, "invoice"));
    if (shown > Number(note.quantity) + 1e-9) {
      violations.push(`delivery note item ${note.id}: invoiced + remaining ${shown} > ${note.quantity}`);
    }
  }
  const allocated = allocateInvoiceable(items, notes.map((note) => note.id));
  const first = notes.find((note) => chain.remaining(note.id, "invoice").greaterThan(ZERO));
  if (first !== undefined) {
    const got = allocated.get(first.id);
    if (got === undefined || !got.equals(chain.remaining(first.id, "invoice"))) {
      violations.push(`allocation of the newest invoiceable note ${first.id}: ${got?.toFixed(3)}`);
    }
  }
  for (const [id, quantity] of allocated) {
    if (quantity.greaterThan(chain.remaining(id, "invoice"))) {
      violations.push(`allocation of ${id} above its remaining`);
    }
  }
  return violations;
}
