import { describe, expect, it } from "vitest";

import { t } from "@/i18n/es";
import type { FiscalDocumentResult, SaleDelivery } from "@/server/services/documents";

import { type SaleOutcomeInput, saleOutcome } from "./outcomes";

const invoice = (status: FiscalDocumentResult["status"], change: Partial<FiscalDocumentResult> = {}): FiscalDocumentResult => ({
  id: 50,
  type: "invoice",
  letter: "B",
  pointOfSale: 3,
  status,
  number: status === "authorized" ? 12 : null,
  date: "2026-11-29",
  cae: status === "authorized" ? "71234567890123" : null,
  caeDueDate: status === "authorized" ? "2026-12-09" : null,
  customerId: 1,
  total: "1210.00",
  originId: null,
  paymentTerm: "cash",
  isStockpile: false,
  returnsGoods: false,
  errors: status === "voided" ? [{ code: 10015, message: "Rechazado" }] : [],
  observations: [],
  unavailableReason: null,
  processingFailed: false,
  ...change,
});

const note = { id: 60, status: "issued" as const, number: 7, date: "2026-11-29", customerId: 1, originId: 50, stockWarnings: [] };

function input(change: Partial<SaleOutcomeInput>): SaleOutcomeInput {
  return {
    invoice: invoice("authorized"),
    delivery: { status: "not_requested" },
    reused: false,
    deliveryUnknown: false,
    earlierDeliveryNotes: [],
    facts: { paymentTerm: "cash", receiptIssued: true, deliveryNotes: [] },
    ...change,
  };
}

describe("sale result screen", () => {
  it("rejected after 'entregar ahora': the main action invoices the delivery note, never a new sale", () => {
    const delivery: SaleDelivery = { status: "delivered", deliveryNote: note, beforeAuthorization: true, invoiceVoided: true };
    const outcome = saleOutcome(
      input({
        invoice: invoice("voided"),
        delivery,
        facts: { paymentTerm: "cash", receiptIssued: false, deliveryNotes: [] },
      }),
    );
    expect(outcome.fiscal.state).toBe("rejected");
    expect(outcome.next).toEqual({
      kind: "invoice_delivery_note",
      note: { id: 60, pointOfSale: 3, number: 7 },
      label: "Remito 0003-00000007",
    });
    expect(outcome.goodsLeftWith?.label).toBe("Remito 0003-00000007");
    expect(outcome.receipt).toBe("not_applicable");
  });

  it("rejected without delivery: back to the editor with the same cart", () => {
    const outcome = saleOutcome(input({ invoice: invoice("voided"), delivery: { status: "invoice_voided" } }));
    expect(outcome.next).toEqual({ kind: "back_to_editor" });
    expect(outcome.goodsLeftWith).toBeNull();
  });

  it("pending with the goods delivered: a later rejection would point at that delivery note", () => {
    const outcome = saleOutcome(
      input({
        invoice: invoice("pending_cae"),
        delivery: { status: "delivered", deliveryNote: note, beforeAuthorization: true },
        facts: { paymentTerm: "cash", receiptIssued: false, deliveryNotes: [{ id: 60, pointOfSale: 3, number: 7 }] },
      }),
    );
    expect(outcome.next).toEqual({ kind: "new" });
    expect(outcome.ifRejected.kind).toBe("invoice_delivery_note");
    expect(outcome.goodsLeftWith).toBeNull();
    expect(outcome.receipt).toBe("on_authorization");
  });

  it("surfaces the delivery notes of an earlier rejected submit and an unknown delivery", () => {
    const earlier = [{ id: 61, pointOfSale: 3, number: 8 }];
    const outcome = saleOutcome(
      input({ delivery: { status: "nothing_to_deliver" }, earlierDeliveryNotes: earlier, deliveryUnknown: true }),
    );
    expect(outcome.notices).toEqual([
      t("counter.result.earlierDelivery", { labels: "Remito 0003-00000008" }),
      t("counter.result.deliveryUnknown"),
    ]);
    expect(outcome.ifRejected.kind).toBe("invoice_delivery_note");
  });

  it("a reused invoice describes what is stored: its term, its receipt and its delivery notes", () => {
    const stored = saleOutcome(
      input({
        reused: true,
        invoice: invoice("authorized", { paymentTerm: "account" }),
        delivery: { status: "nothing_to_deliver" },
        facts: { paymentTerm: "account", receiptIssued: false, deliveryNotes: [] },
      }),
    );
    expect(stored.reused).toBe(true);
    expect(stored.paymentTerm).toBe("account");
    expect(stored.receipt).toBe("not_applicable");
    expect(stored.delivery.text).toBe(t("counter.result.storedNoDelivery"));

    const delivered = saleOutcome(
      input({ reused: true, facts: { paymentTerm: "cash", receiptIssued: true, deliveryNotes: [{ id: 60, pointOfSale: 3, number: 7 }] } }),
    );
    expect(delivered.receipt).toBe("issued");
    expect(delivered.delivery.text).toBe(t("counter.result.storedDelivered", { labels: "Remito 0003-00000007" }));
  });

  it("an authorized cash sale without receipt says so; unreadable facts say so too", () => {
    expect(saleOutcome(input({ facts: { paymentTerm: "cash", receiptIssued: false, deliveryNotes: [] } })).receipt).toBe("missing");
    const unknown = saleOutcome(input({ facts: null }));
    expect(unknown.receipt).toBe("unknown");
    expect(unknown.notices).toContain(t("counter.result.factsUnknown"));
  });
});
