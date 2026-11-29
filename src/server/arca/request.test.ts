import { describe, expect, it } from "vitest";

import { DomainError } from "@/domain/errors";
import { add, toMoneyString } from "@/domain/money";
import { calculateDocumentTotals } from "@/domain/totals";

import { buildAuthorizationRequest, findRequestIssues, type AuthorizationDocumentInput } from "./request";
import { TEST_ISSUER_CUIT } from "./test-support";

const RI_CUSTOMER = { vatCondition: "vat_registered", docType: "cuit", docNumber: "20-12345678-6" } as const;

function input(overrides: Partial<AuthorizationDocumentInput> = {}): AuthorizationDocumentInput {
  return {
    kind: "invoice",
    letter: "A",
    pointOfSale: 3,
    number: 125,
    issueDate: "2026-11-29",
    customer: RI_CUSTOMER,
    totals: calculateDocumentTotals([
      { quantity: "10", unitPrice: "8500.00", vatRate: "21" },
      { quantity: "2.5", unitPrice: "1234.57", vatRate: "21", discountPct: "5" },
    ]),
    ...overrides,
  };
}

function domainCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  return undefined;
}

describe("buildAuthorizationRequest", () => {
  it("builds an A invoice to a vat-registered customer", () => {
    const request = buildAuthorizationRequest(input());
    // 85000 + round(2.5 x 1234.57 x 0.95 = 2932.10375) = 87932.10; VAT round(87932.10 x 0.21).
    expect(request).toEqual({
      voucherType: 1,
      pointOfSale: 3,
      number: 125,
      issueDate: "2026-11-29",
      concept: 1,
      customer: { docType: 80, docNumber: "20123456786", vatConditionId: 1 },
      amounts: {
        netTaxed: "87932.10",
        nonTaxed: "0.00",
        exempt: "0.00",
        vat: "18465.74",
        otherTaxes: "0.00",
        total: "106397.84",
      },
      vat: [{ aliquotId: 5, base: "87932.10", amount: "18465.74" }],
      associatedVouchers: [],
    });
    expect(findRequestIssues(request)).toEqual([]);
  });

  it("builds a B invoice to an anonymous final consumer (doc 99, number 0)", () => {
    const request = buildAuthorizationRequest(
      input({
        letter: "B",
        customer: { vatCondition: "final_consumer", docType: null, docNumber: null },
      }),
    );
    expect(request.voucherType).toBe(6);
    expect(request.customer).toEqual({ docType: 99, docNumber: "0", vatConditionId: 5 });
    // B vouchers also report net and VAT to ARCA; only the printout shows VAT included.
    expect(request.amounts.netTaxed).toBe("87932.10");
    expect(findRequestIssues(request)).toEqual([]);
  });

  it("maps DNI to 96 and each VAT condition to the ARCA receptor code", () => {
    const dni = buildAuthorizationRequest(
      input({ letter: "B", customer: { vatCondition: "final_consumer", docType: "dni", docNumber: "30.123.456" } }),
    );
    expect(dni.customer).toEqual({ docType: 96, docNumber: "30123456", vatConditionId: 5 });

    const conditions = {
      vat_registered: ["A", 1],
      monotax: ["A", 6],
      vat_exempt: ["B", 4],
      final_consumer: ["B", 5],
    } as const;
    for (const [vatCondition, [letter, code]] of Object.entries(conditions)) {
      const request = buildAuthorizationRequest(
        input({ letter, customer: { vatCondition: vatCondition as keyof typeof conditions, docType: "cuit", docNumber: "20123456786" } }),
      );
      expect(request.customer.vatConditionId).toBe(code);
    }
  });

  it("reports one aliquot per rate with mixed rates, ascending by aliquot id", () => {
    const totals = calculateDocumentTotals([
      { quantity: "1", unitPrice: "1000.00", vatRate: "27" },
      { quantity: "3", unitPrice: "333.33", vatRate: "10.5" },
      { quantity: "1", unitPrice: "500.00", vatRate: "21" },
      { quantity: "1", unitPrice: "100.00", vatRate: "0" },
    ]);
    const request = buildAuthorizationRequest(input({ totals }));
    expect(request.vat).toEqual([
      { aliquotId: 3, base: "100.00", amount: "0.00" },
      { aliquotId: 4, base: "999.99", amount: "105.00" },
      { aliquotId: 5, base: "500.00", amount: "105.00" },
      { aliquotId: 6, base: "1000.00", amount: "270.00" },
    ]);
    expect(request.amounts).toMatchObject({ netTaxed: "2599.99", vat: "480.00", total: "3079.99" });
    expect(findRequestIssues(request)).toEqual([]);
  });

  it("builds a credit note A with the invoice it reverts", () => {
    const request = buildAuthorizationRequest(
      input({
        kind: "credit_note",
        number: 7,
        associatedVoucher: {
          kind: "invoice",
          letter: "A",
          pointOfSale: 3,
          number: 125,
          issueDate: "2026-11-20",
          issuerCuit: "30-71234567-1",
        },
      }),
    );
    expect(request.voucherType).toBe(3);
    expect(request.associatedVouchers).toEqual([
      { voucherType: 1, pointOfSale: 3, number: 125, issueDate: "2026-11-20", issuerCuit: TEST_ISSUER_CUIT },
    ]);
    expect(findRequestIssues(request)).toEqual([]);
  });

  it("builds a credit note B and a debit note B", () => {
    const origin = {
      kind: "invoice",
      letter: "B",
      pointOfSale: 3,
      number: 40,
      issueDate: "2026-11-01",
      issuerCuit: TEST_ISSUER_CUIT,
    } as const;
    const customer = { vatCondition: "final_consumer", docType: null, docNumber: null } as const;
    const credit = buildAuthorizationRequest(input({ kind: "credit_note", letter: "B", customer, associatedVoucher: origin }));
    const debit = buildAuthorizationRequest(input({ kind: "debit_note", letter: "B", customer, associatedVoucher: origin }));
    expect(credit.voucherType).toBe(8);
    expect(debit.voucherType).toBe(7);
    expect(credit.associatedVouchers[0]?.voucherType).toBe(6);
  });

  it("rejects what a user can cause with domain errors", () => {
    expect(
      domainCode(() =>
        buildAuthorizationRequest(input({ customer: { vatCondition: "monotax", docType: "dni", docNumber: "30123456" } })),
      ),
    ).toBe("fiscal_customer_cuit_required");
    expect(
      domainCode(() =>
        buildAuthorizationRequest(input({ customer: { vatCondition: "vat_registered", docType: null, docNumber: null } })),
      ),
    ).toBe("fiscal_customer_cuit_required");
    expect(
      domainCode(() =>
        buildAuthorizationRequest(input({ customer: { ...RI_CUSTOMER, docNumber: "20-12345678-0" } })),
      ),
    ).toBe("invalid_cuit");
    expect(domainCode(() => buildAuthorizationRequest(input({ kind: "credit_note" })))).toBe(
      "fiscal_associated_voucher_required",
    );
    expect(
      domainCode(() =>
        buildAuthorizationRequest(
          input({
            kind: "credit_note",
            associatedVoucher: {
              kind: "invoice",
              letter: "B",
              pointOfSale: 3,
              number: 1,
              issueDate: "2026-11-01",
              issuerCuit: TEST_ISSUER_CUIT,
            },
          }),
        ),
      ),
    ).toBe("fiscal_associated_voucher_mismatch");
  });

  it("throws plain errors for programmer mistakes", () => {
    const totals = calculateDocumentTotals([{ quantity: "1", unitPrice: "100.00", vatRate: "21" }]);
    expect(() => buildAuthorizationRequest(input({ totals: { ...totals, total: "121.01" } }))).toThrow(
      /do not add up/,
    );
    expect(() => buildAuthorizationRequest(input({ number: 0 }))).toThrow(/number/);
    expect(() => buildAuthorizationRequest(input({ pointOfSale: 1.5 }))).toThrow(/pointOfSale/);
    expect(() => buildAuthorizationRequest(input({ issueDate: "2026-02-30" }))).toThrow(/issueDate/);
    expect(() =>
      buildAuthorizationRequest(
        input({
          associatedVoucher: {
            kind: "invoice",
            letter: "A",
            pointOfSale: 3,
            number: 1,
            issueDate: "2026-11-01",
            issuerCuit: TEST_ISSUER_CUIT,
          },
        }),
      ),
    ).toThrow(/invoice has no associated/);
  });
});

describe("findRequestIssues", () => {
  const good = () => buildAuthorizationRequest(input());

  it("detects totals that do not add up", () => {
    const request = good();
    expect(findRequestIssues({ ...request, amounts: { ...request.amounts, total: "1.00" } })).toEqual([
      "total_mismatch",
    ]);
    expect(
      findRequestIssues({ ...request, vat: [{ ...request.vat[0]!, base: "87932.00" }] }),
    ).toContain("net_mismatch");
  });

  it("detects VAT that does not match base x rate beyond one cent", () => {
    const request = good();
    const offByOne = { ...request.vat[0]!, amount: "18465.75" };
    const offByTwo = { ...request.vat[0]!, amount: "18465.76" };
    const withLine = (line: typeof offByOne) => ({
      ...request,
      vat: [line],
      amounts: {
        ...request.amounts,
        vat: line.amount,
        total: toMoneyString(add(request.amounts.netTaxed, line.amount)),
      },
    });
    expect(findRequestIssues(withLine(offByOne))).not.toContain("vat_line_mismatch");
    expect(findRequestIssues(withLine(offByTwo))).toContain("vat_line_mismatch");
  });

  it("detects receptor problems and missing associations", () => {
    const request = good();
    expect(
      findRequestIssues({ ...request, customer: { docType: 96, docNumber: "30123456", vatConditionId: 1 } }),
    ).toContain("class_a_requires_cuit");
    expect(
      findRequestIssues({ ...request, customer: { ...request.customer, vatConditionId: 5 } }),
    ).toContain("receptor_condition_invalid");
    expect(findRequestIssues({ ...request, voucherType: 3 })).toEqual(["associated_voucher_required"]);
  });
});
