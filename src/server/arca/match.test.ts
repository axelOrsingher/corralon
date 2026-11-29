import { describe, expect, it } from "vitest";

import { calculateDocumentTotals } from "@/domain/totals";

import { isSameVoucher } from "./match";
import { buildAuthorizationRequest } from "./request";
import type { VoucherLookup } from "./types";

const request = buildAuthorizationRequest({
  kind: "invoice",
  letter: "A",
  pointOfSale: 3,
  number: 126,
  issueDate: "2026-11-29",
  customer: { vatCondition: "vat_registered", docType: "cuit", docNumber: "20-12345678-6" },
  totals: calculateDocumentTotals([{ quantity: "1", unitPrice: "100.00", vatRate: "21" }]),
});

/** What FECompConsultar gives back for that request. */
const lookup: VoucherLookup = {
  voucherType: 1,
  pointOfSale: 3,
  number: 126,
  issueDate: "2026-11-29",
  customerDocType: 80,
  customerDocNumber: "20123456786",
  total: "121.00",
  netTaxed: "100.00",
  vat: "21.00",
  cae: "76482915736284",
  caeDueDate: "2026-12-09",
};

describe("isSameVoucher", () => {
  it("recognises our voucher", () => {
    expect(isSameVoucher(lookup, request)).toBe(true);
    // Amounts compare as decimals, document numbers without leading zeros.
    expect(isSameVoucher({ ...lookup, total: "121" }, request)).toBe(true);
    expect(isSameVoucher({ ...lookup, customerDocNumber: "020123456786" }, request)).toBe(true);
  });

  it("rejects a voucher that differs in total, document, date or key", () => {
    const different: Partial<VoucherLookup>[] = [
      { total: "121.01" },
      { customerDocType: 96 },
      { customerDocNumber: "20123456787" },
      { issueDate: "2026-11-28" },
      { number: 127 },
      { pointOfSale: 4 },
      { voucherType: 6 },
      { total: "not a number" },
    ];
    for (const change of different) {
      expect(isSameVoucher({ ...lookup, ...change }, request), JSON.stringify(change)).toBe(false);
    }
  });

  it("compares against the attempt as sent: a re-dated request does not match the old voucher", () => {
    expect(isSameVoucher(lookup, { ...request, issueDate: "2026-12-02" })).toBe(false);
  });

  it("anonymous consumer: doc type 99 with number 0", () => {
    const anonymous = buildAuthorizationRequest({
      kind: "invoice",
      letter: "B",
      pointOfSale: 3,
      number: 9,
      issueDate: "2026-11-29",
      customer: { vatCondition: "final_consumer", docType: null, docNumber: null },
      totals: calculateDocumentTotals([{ quantity: "1", unitPrice: "100.00", vatRate: "21" }]),
    });
    expect(
      isSameVoucher(
        { ...lookup, voucherType: 6, number: 9, customerDocType: 99, customerDocNumber: "0" },
        anonymous,
      ),
    ).toBe(true);
  });
});
