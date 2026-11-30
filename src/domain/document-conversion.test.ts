import { describe, expect, it } from "vitest";

import {
  type ChainItem,
  ConversionChain,
  type ConversionTarget,
  assertConversion,
  canConvert,
  formatDocumentNumber,
  isConversionAllowed,
} from "./document-conversion";
import { DomainError } from "./errors";
import type { DocumentStatus, DocumentType } from "./types";

function codeOf(fn: () => void): string | null {
  try {
    fn();
    return null;
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
}

describe("canConvert / assertConversion", () => {
  it("follows quote -> invoice / delivery note -> credit note", () => {
    expect(canConvert("quote", "invoice")).toBe(true);
    expect(canConvert("quote", "delivery_note")).toBe(true);
    expect(canConvert("invoice", "delivery_note")).toBe(true);
    expect(canConvert("invoice", "credit_note")).toBe(true);
    expect(canConvert("delivery_note", "invoice")).toBe(true);
    expect(canConvert("quote", "credit_note")).toBe(false);
    expect(canConvert("receipt", "invoice")).toBe(false);
    expect(canConvert("quote", "quote")).toBe(false);
    expect(canConvert("invoice", "invoice")).toBe(false);
    expect(canConvert("delivery_note", "delivery_note")).toBe(false);
  });

  it("needs an authorized origin for a credit note", () => {
    expect(codeOf(() => assertConversion("invoice", "pending_cae", "delivery_note"))).toBeNull();
    expect(codeOf(() => assertConversion("invoice", "pending_cae", "credit_note"))).toBe(
      "invalid_conversion",
    );
    expect(isConversionAllowed("invoice", "authorized", "credit_note")).toBe(true);
  });

  it("rejects drafts and voided origins", () => {
    expect(codeOf(() => assertConversion("quote", "issued", "invoice"))).toBeNull();
    for (const status of ["draft", "voided"] as const) {
      expect(codeOf(() => assertConversion("quote", status, "invoice"))).toBe("invalid_conversion");
    }
  });

  it("orders and debit notes are out of Vuelta 1 (DECISIONES 16)", () => {
    expect(codeOf(() => assertConversion("quote", "issued", "order"))).toBe(
      "document_type_not_available",
    );
    expect(codeOf(() => assertConversion("order", "issued", "invoice"))).toBe(
      "document_type_not_available",
    );
    expect(codeOf(() => assertConversion("invoice", "authorized", "debit_note"))).toBe(
      "document_type_not_available",
    );
    expect(codeOf(() => assertConversion("debit_note", "authorized", "credit_note"))).toBe(
      "document_type_not_available",
    );
  });
});

/** Builds chains by hand: one item per document, linked by `origin`. */
function chain(
  nodes: readonly {
    id: number;
    origin?: number;
    type: DocumentType;
    status: DocumentStatus;
    qty: string;
    returnsGoods?: boolean;
  }[],
  options: { excludeDocumentId?: number } = {},
) {
  const items: ChainItem[] = nodes.map((node) => ({
    id: node.id,
    originItemId: node.origin ?? null,
    documentId: node.id * 10,
    documentType: node.type,
    documentStatus: node.status,
    quantity: node.qty,
    returnsGoods: node.returnsGoods ?? false,
  }));
  return new ConversionChain(items, options);
}

const left = (c: ConversionChain, id: number, target: ConversionTarget) =>
  c.remaining(id, target).toFixed(3);

describe("ConversionChain", () => {
  it("quote 100 -> delivery note 100 -> invoice -> nothing left to deliver from the invoice", () => {
    const c = chain([
      { id: 1, type: "quote", status: "issued", qty: "100" },
      { id: 2, origin: 1, type: "delivery_note", status: "issued", qty: "100" },
      { id: 3, origin: 2, type: "invoice", status: "authorized", qty: "100" },
    ]);
    expect(left(c, 3, "delivery_note")).toBe("0.000");
    expect(left(c, 1, "delivery_note")).toBe("0.000");
    expect(left(c, 1, "invoice")).toBe("0.000");
    expect(left(c, 2, "invoice")).toBe("0.000");
    expect(c.totals(1).delivered.toFixed(3)).toBe("100.000");
    expect(c.totals(1).invoiced.toFixed(3)).toBe("100.000");
  });

  it("quote -> delivery note 100 and quote -> invoice 100: nothing left to deliver", () => {
    const c = chain([
      { id: 1, type: "quote", status: "issued", qty: "100" },
      { id: 2, origin: 1, type: "delivery_note", status: "issued", qty: "100" },
      { id: 3, origin: 1, type: "invoice", status: "authorized", qty: "100" },
    ]);
    expect(left(c, 3, "delivery_note")).toBe("0.000");
    expect(left(c, 3, "credit_note")).toBe("100.000");
  });

  it("a standalone delivery note -> invoice -> delivery note does not deliver twice", () => {
    const c = chain([
      { id: 1, type: "delivery_note", status: "issued", qty: "40" },
      { id: 2, origin: 1, type: "invoice", status: "authorized", qty: "40" },
    ]);
    expect(left(c, 2, "delivery_note")).toBe("0.000");
    // An invoice item counts itself: only what was credited could be invoiced again.
    expect(left(c, 1, "invoice")).toBe("0.000");
  });

  it("counts partial children, drafts and voided documents do not count", () => {
    const c = chain([
      { id: 1, type: "quote", status: "issued", qty: "100" },
      { id: 2, origin: 1, type: "invoice", status: "pending_cae", qty: "60" },
      { id: 3, origin: 1, type: "invoice", status: "draft", qty: "40" },
      { id: 4, origin: 1, type: "delivery_note", status: "voided", qty: "70" },
      { id: 5, origin: 2, type: "delivery_note", status: "issued", qty: "10" },
    ]);
    expect(left(c, 1, "invoice")).toBe("40.000");
    expect(left(c, 1, "delivery_note")).toBe("90.000");
    expect(left(c, 2, "delivery_note")).toBe("50.000");
    // A pending_cae invoice cannot be credited yet.
    expect(left(c, 2, "credit_note")).toBe("0.000");
  });

  it("credit notes give back invoicing and take away what is left to deliver", () => {
    const c = chain([
      { id: 1, type: "quote", status: "issued", qty: "100" },
      { id: 2, origin: 1, type: "invoice", status: "authorized", qty: "60" },
      { id: 3, origin: 2, type: "delivery_note", status: "issued", qty: "10" },
      { id: 4, origin: 2, type: "credit_note", status: "authorized", qty: "15" },
    ]);
    expect(c.totals(1).invoiced.toFixed(3)).toBe("45.000");
    expect(c.totals(1).credited.toFixed(3)).toBe("15.000");
    expect(left(c, 1, "invoice")).toBe("55.000");
    // 60 - 10 delivered - 15 credited without return.
    expect(left(c, 2, "delivery_note")).toBe("35.000");
    expect(left(c, 2, "credit_note")).toBe("45.000");
  });

  it("a fully credited invoice has nothing left to deliver and can be invoiced again", () => {
    const c = chain([
      { id: 1, type: "quote", status: "issued", qty: "10" },
      { id: 2, origin: 1, type: "invoice", status: "authorized", qty: "10" },
      { id: 3, origin: 2, type: "credit_note", status: "authorized", qty: "10" },
    ]);
    expect(left(c, 2, "delivery_note")).toBe("0.000");
    expect(left(c, 2, "credit_note")).toBe("0.000");
    expect(left(c, 1, "invoice")).toBe("10.000");
  });

  it("a credit note that brings the goods back (T12) lets them be delivered again", () => {
    const c = chain([
      { id: 1, type: "invoice", status: "authorized", qty: "100" },
      { id: 2, origin: 1, type: "delivery_note", status: "issued", qty: "30" },
      { id: 3, origin: 1, type: "credit_note", status: "authorized", qty: "20", returnsGoods: true },
    ]);
    // Invoiced 80, delivered 30 - 20 back = 10: 70 left to deliver.
    expect(c.totals(1).delivered.toFixed(3)).toBe("10.000");
    expect(left(c, 1, "delivery_note")).toBe("70.000");
  });

  it("several branches of the same root share the root's quantity", () => {
    const c = chain([
      { id: 1, type: "quote", status: "issued", qty: "10" },
      { id: 2, origin: 1, type: "invoice", status: "authorized", qty: "10" },
      { id: 3, origin: 1, type: "delivery_note", status: "issued", qty: "4" },
      { id: 4, origin: 2, type: "delivery_note", status: "issued", qty: "5" },
    ]);
    expect(left(c, 1, "delivery_note")).toBe("1.000");
    expect(left(c, 2, "delivery_note")).toBe("1.000");
  });

  it("never goes below zero and can leave a document out", () => {
    const c = chain(
      [
        { id: 1, type: "quote", status: "issued", qty: "10" },
        { id: 2, origin: 1, type: "delivery_note", status: "issued", qty: "8" },
        { id: 3, origin: 1, type: "delivery_note", status: "issued", qty: "8" },
      ],
      { excludeDocumentId: 30 },
    );
    expect(left(c, 1, "delivery_note")).toBe("2.000");
    const all = chain([
      { id: 1, type: "quote", status: "issued", qty: "10" },
      { id: 2, origin: 1, type: "delivery_note", status: "issued", qty: "8" },
      { id: 3, origin: 1, type: "delivery_note", status: "issued", qty: "8" },
    ]);
    expect(left(all, 1, "delivery_note")).toBe("0.000");
  });

  it("only an authorized invoice item can be credited", () => {
    const c = chain([{ id: 1, type: "quote", status: "issued", qty: "10" }]);
    expect(left(c, 1, "credit_note")).toBe("0.000");
    expect(c.ancestors(1).map((item) => item.id)).toEqual([1]);
  });
});

describe("ConversionChain: returned goods never reopen capacity beyond what was sold", () => {
  it("A: delivery note 10 -> invoice -> credit note returning 4: nothing left to deliver", () => {
    const c = chain([
      { id: 1, type: "delivery_note", status: "issued", qty: "10" },
      { id: 2, origin: 1, type: "invoice", status: "authorized", qty: "10" },
      { id: 3, origin: 2, type: "credit_note", status: "authorized", qty: "4", returnsGoods: true },
    ]);
    expect(left(c, 2, "delivery_note")).toBe("0.000");
    expect(c.deliveredOf(2).toFixed(3)).toBe("10.000");
    expect(c.totals(2).returned.toFixed(3)).toBe("4.000");
  });

  it("B: quote 10 -> delivery 4; quote -> invoice 10 -> credit note returning 4: 6 left", () => {
    const c = chain([
      { id: 1, type: "quote", status: "issued", qty: "10" },
      { id: 2, origin: 1, type: "delivery_note", status: "issued", qty: "4" },
      { id: 3, origin: 1, type: "invoice", status: "authorized", qty: "10" },
      { id: 4, origin: 3, type: "credit_note", status: "authorized", qty: "4", returnsGoods: true },
    ]);
    expect(left(c, 3, "delivery_note")).toBe("6.000");
    expect(c.deliveredOf(3).toFixed(3)).toBe("4.000");
  });

  it("C: delivery note 10 -> invoice -> full credit note with return: nothing left", () => {
    const c = chain([
      { id: 1, type: "delivery_note", status: "issued", qty: "10" },
      { id: 2, origin: 1, type: "invoice", status: "authorized", qty: "10" },
      { id: 3, origin: 2, type: "credit_note", status: "authorized", qty: "10", returnsGoods: true },
    ]);
    expect(left(c, 2, "delivery_note")).toBe("0.000");
  });

  it("goods returned that left through the quote never raise the invoice above what is still sold", () => {
    const c = chain([
      { id: 1, type: "quote", status: "issued", qty: "10" },
      { id: 2, origin: 1, type: "delivery_note", status: "issued", qty: "3" },
      { id: 3, origin: 1, type: "invoice", status: "authorized", qty: "5" },
      { id: 4, origin: 3, type: "credit_note", status: "authorized", qty: "2", returnsGoods: true },
    ]);
    // Sold 5 - 2 = 3; the invoice itself delivered nothing.
    expect(left(c, 3, "delivery_note")).toBe("3.000");
  });

  it("a return under the quote's invoice does not reopen the quote (needs a new sale)", () => {
    const c = chain([
      { id: 1, type: "quote", status: "issued", qty: "10" },
      { id: 2, origin: 1, type: "invoice", status: "authorized", qty: "10" },
      { id: 3, origin: 2, type: "delivery_note", status: "issued", qty: "10" },
      { id: 4, origin: 2, type: "credit_note", status: "authorized", qty: "10", returnsGoods: true },
    ]);
    expect(left(c, 1, "delivery_note")).toBe("0.000");
    expect(left(c, 2, "delivery_note")).toBe("0.000");
    // It can be invoiced again from the quote, but that invoice has nothing to deliver.
    expect(left(c, 1, "invoice")).toBe("10.000");
  });

  it("property: random chains never deliver more than the root quantity", () => {
    // Deterministic PRNG (mulberry32), so a failure can be replayed.
    const random = (seed: number) => () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const rootTypes: DocumentType[] = ["quote", "invoice", "delivery_note"];
    for (let run = 0; run < 400; run += 1) {
      const rnd = random(run + 1);
      const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)]!;
      const rootQty = 1 + Math.floor(rnd() * 20);
      const rootType = pick(rootTypes);
      const items: ChainItem[] = [
        {
          id: 1,
          originItemId: null,
          documentId: 10,
          documentType: rootType,
          documentStatus: rootType === "invoice" ? "authorized" : "issued",
          quantity: String(rootQty),
          returnsGoods: false,
        },
      ];
      const build = () => new ConversionChain(items);
      const rootDelivered = (c: ConversionChain) => c.totals(1).delivered;

      for (let step = 0; step < 25; step += 1) {
        const c = build();
        const action = rnd();
        if (action < 0.7) {
          // Convert a random item into a random allowed target, up to what is left.
          const origin = pick(items);
          const target = pick(["invoice", "delivery_note", "credit_note"] as const);
          if (!isConversionAllowed(origin.documentType, origin.documentStatus, target)) continue;
          const leftNow = c.remaining(origin.id, target);
          if (leftNow.lessThanOrEqualTo(0)) continue;
          const quantity = leftNow.times(rnd()).toDecimalPlaces(3, 0).plus("0.001");
          const id = items.length + 1;
          const candidate: ChainItem = {
            id,
            originItemId: origin.id,
            documentId: id * 10,
            documentType: target,
            documentStatus:
              target === "delivery_note" ? "issued" : rnd() < 0.7 ? "authorized" : "pending_cae",
            quantity: (quantity.greaterThan(leftNow) ? leftNow : quantity).toFixed(3),
            returnsGoods: target === "credit_note" && rnd() < 0.6,
          };
          items.push(candidate);
          // `returns_exceed_delivered`: the service refuses it (nothing written).
          if (rootDelivered(build()).isNegative()) items.pop();
        } else {
          // Status changes: authorize / reject a pending document, void a delivery note or quote.
          const node = pick(items);
          const before = node.documentStatus;
          if (node.documentStatus === "pending_cae") {
            node.documentStatus = rnd() < 0.5 ? "authorized" : "voided";
          } else if (
            (node.documentType === "delivery_note" || node.documentType === "quote") &&
            node.documentStatus === "issued"
          ) {
            node.documentStatus = "voided";
          } else {
            continue;
          }
          // `delivery_note_has_returns`: the service refuses it.
          if (rootDelivered(build()).isNegative()) node.documentStatus = before;
        }

        const after = build();
        const counted = (type: DocumentType, statuses: DocumentStatus[], returns = false) =>
          items
            .filter(
              (item) =>
                item.documentType === type &&
                statuses.includes(item.documentStatus) &&
                (!returns || item.returnsGoods),
            )
            .reduce((sum, item) => sum + Number(item.quantity), 0);
        const deliveries = counted("delivery_note", ["issued"]);
        const returns = counted("credit_note", ["authorized", "pending_cae"], true);
        const context = `run ${run} step ${step}: ${JSON.stringify(items)}`;
        expect(deliveries - returns, context).toBeLessThanOrEqual(rootQty + 1e-9);
        expect(deliveries, context).toBeLessThanOrEqual(rootQty + 1e-9);
        expect(deliveries - returns, context).toBeGreaterThanOrEqual(-1e-9);
        for (const item of items) {
          expect(after.deliveredOf(item.id).isNegative(), context).toBe(false);
          expect(after.remaining(item.id, "delivery_note").isNegative(), context).toBe(false);
        }
      }
    }
  });
});

describe("formatDocumentNumber", () => {
  it("pads point of sale and number", () => {
    expect(formatDocumentNumber(3, 23)).toBe("0003-00000023");
    expect(formatDocumentNumber(12, 12345678)).toBe("0012-12345678");
  });
});
