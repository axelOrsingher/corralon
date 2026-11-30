import { describe, expect, it } from "vitest";

import { DomainError } from "./errors";
import { toDecimal } from "./money";
import {
  MAX_PAYMENT_AMOUNT,
  MAX_PAYMENT_LINES,
  accountPosition,
  applicableReceiptBalance,
  assertReceiptBalanceApplicable,
  positionAfterReceipt,
  allocateOldestFirst,
  applicableAmount,
  assertApplicationsWithin,
  normalizeApplications,
  normalizePaymentLines,
  openAmount,
  receiptTotals,
} from "./payments";

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  throw new Error("expected a DomainError");
}

describe("normalizePaymentLines", () => {
  it("normalizes amounts and references", () => {
    expect(
      normalizePaymentLines([
        { method: "cash", amount: "100" },
        { method: "check", amount: "50.5", reference: "  Cheque 123  " },
        { method: "card", amount: "0.01", reference: "   " },
      ]),
    ).toEqual([
      { method: "cash", amount: "100.00", reference: null },
      { method: "check", amount: "50.50", reference: "Cheque 123" },
      { method: "card", amount: "0.01", reference: null },
    ]);
  });

  it("rejects empty receipts, bad amounts, bad methods and long references", () => {
    expect(codeOf(() => normalizePaymentLines([]))).toBe("receipt_without_payments");
    for (const amount of ["0", "-1", "1.005", "abc", "1,5", ""]) {
      expect(codeOf(() => normalizePaymentLines([{ method: "cash", amount }]))).toBe(
        "invalid_payment_amount",
      );
    }
    expect(
      codeOf(() => normalizePaymentLines([{ method: "bitcoin" as "cash", amount: "1" }])),
    ).toBe("invalid_payment_method");
    expect(
      codeOf(() => normalizePaymentLines([{ method: "cash", amount: "1", reference: "x".repeat(101) }])),
    ).toBe("payment_reference_too_long");
    const many = Array.from({ length: MAX_PAYMENT_LINES + 1 }, () => ({ method: "cash" as const, amount: "1" }));
    expect(codeOf(() => normalizePaymentLines(many))).toBe("too_many_payment_lines");
  });
});

describe("normalizeApplications", () => {
  it("accepts an empty list and normalizes amounts", () => {
    expect(normalizeApplications([])).toEqual([]);
    expect(normalizeApplications([{ documentId: 3, amount: "10.1" }])).toEqual([
      { documentId: 3, amount: "10.10" },
    ]);
  });

  it("rejects duplicates, bad ids and bad amounts", () => {
    expect(
      codeOf(() =>
        normalizeApplications([
          { documentId: 3, amount: "1" },
          { documentId: 3, amount: "2" },
        ]),
      ),
    ).toBe("duplicate_application");
    expect(codeOf(() => normalizeApplications([{ documentId: 0, amount: "1" }]))).toBe(
      "application_document_invalid",
    );
    expect(codeOf(() => normalizeApplications([{ documentId: 1, amount: "0" }]))).toBe(
      "invalid_application_amount",
    );
  });
});

describe("open amounts", () => {
  it("is total minus credited minus applied, and only a positive one can take money", () => {
    expect(openAmount({ total: "1210.00", credited: "210.00", applied: "500.00" })).toBe("500.00");
    expect(openAmount({ total: "100.00", credited: "100.00", applied: "100.00" })).toBe("-100.00");
    expect(applicableAmount("-100.00")).toBe("0.00");
    expect(applicableAmount("12.34")).toBe("12.34");
  });
});

describe("allocateOldestFirst", () => {
  const invoices = [
    { documentId: 1, open: "100.00" },
    { documentId: 2, open: "0.00" },
    { documentId: 3, open: "250.50" },
    { documentId: 4, open: "80.00" },
  ];

  it("fills the oldest invoices first and skips the settled ones", () => {
    expect(allocateOldestFirst("300", invoices)).toEqual([
      { documentId: 1, amount: "100.00" },
      { documentId: 3, amount: "200.00" },
    ]);
  });

  it("never allocates more than what is open", () => {
    expect(allocateOldestFirst("10000", invoices)).toEqual([
      { documentId: 1, amount: "100.00" },
      { documentId: 3, amount: "250.50" },
      { documentId: 4, amount: "80.00" },
    ]);
    expect(allocateOldestFirst("0", invoices)).toEqual([]);
  });
});

describe("receiptTotals", () => {
  it("adds payments and applications exactly", () => {
    expect(
      receiptTotals(
        [{ amount: "0.10" }, { amount: "0.20" }],
        [{ amount: "0.25" }],
      ),
    ).toEqual({ total: "0.30", applied: "0.25", unapplied: "0.05" });
  });

  it("assertApplicationsWithin rejects applying more than available", () => {
    expect(() => assertApplicationsWithin([{ amount: "10.00" }], "10.00")).not.toThrow();
    expect(codeOf(() => assertApplicationsWithin([{ amount: "10.01" }], "10.00"))).toBe(
      "applications_exceed_receipt",
    );
  });
});

describe("amount bounds", () => {
  it("rejects a line or a receipt total above MAX_PAYMENT_AMOUNT", () => {
    expect(normalizePaymentLines([{ method: "cash", amount: MAX_PAYMENT_AMOUNT }])[0]!.amount).toBe("9999999999.99");
    expect(codeOf(() => normalizePaymentLines([{ method: "cash", amount: "10000000000" }]))).toBe(
      "payment_amount_too_large",
    );
    expect(codeOf(() => normalizePaymentLines([{ method: "cash", amount: "99999999999999.99" }]))).toBe(
      "payment_amount_too_large",
    );
    expect(
      codeOf(() =>
        normalizePaymentLines([
          { method: "cash", amount: "6000000000" },
          { method: "transfer", amount: "4000000000" },
        ]),
      ),
    ).toBe("receipt_total_too_large");
    expect(codeOf(() => normalizeApplications([{ documentId: 1, amount: "10000000000" }]))).toBe(
      "payment_amount_too_large",
    );
  });
});

describe("accountPosition", () => {
  it("splits the balance: credit and undocumented debt never both, identity always holds", () => {
    const cases = [
      { balance: "1210.00", openTotal: "1210.00" },
      { balance: "-1210.00", openTotal: "0.00" },
      { balance: "1210.00", openTotal: "1210.00" },
      { balance: "11210.00", openTotal: "1210.00" },
      { balance: "-605.00", openTotal: "605.00" },
      { balance: "0.00", openTotal: "0.00" },
    ];
    for (const input of cases) {
      const position = accountPosition(input);
      expect(
        toDecimal(position.openTotal).minus(position.customerCredit).plus(position.undocumentedDebt).equals(input.balance),
      ).toBe(true);
      expect(toDecimal(position.customerCredit).isNegative()).toBe(false);
      expect(toDecimal(position.undocumentedDebt).isNegative()).toBe(false);
      expect(toDecimal(position.customerCredit).isZero() || toDecimal(position.undocumentedDebt).isZero()).toBe(true);
    }
    expect(accountPosition({ balance: "11210.00", openTotal: "1210.00" })).toEqual({
      balance: "11210.00",
      openTotal: "1210.00",
      customerCredit: "0.00",
      undocumentedDebt: "10000.00",
      amountDue: "11210.00",
    });
    expect(accountPosition({ balance: "-605.00", openTotal: "605.00" })).toMatchObject({
      customerCredit: "1210.00",
      undocumentedDebt: "0.00",
      amountDue: "0.00",
    });
  });

  it("a receipt remainder applies only up to the customer's credit", () => {
    expect(applicableReceiptBalance("10000.00", "0.00")).toBe("0.00");
    expect(applicableReceiptBalance("100.00", "30.00")).toBe("30.00");
    expect(applicableReceiptBalance("100.00", "300.00")).toBe("100.00");
    expect(codeOf(() => assertReceiptBalanceApplicable([{ amount: "1210.00" }], "10000.00", "0.00"))).toBe(
      "receipt_credit_already_used",
    );
    expect(codeOf(() => assertReceiptBalanceApplicable([{ amount: "100.01" }], "100.00", "500.00"))).toBe(
      "applications_exceed_receipt",
    );
    expect(() => assertReceiptBalanceApplicable([{ amount: "30.00" }], "100.00", "30.00")).not.toThrow();
  });

  it("positionAfterReceipt: the unapplied part lowers undocumented debt before it becomes credit", () => {
    const before = { balance: "11210.00", openTotal: "1210.00" }; // opening 10.000 + invoice 1.210
    expect(positionAfterReceipt(before, { total: "10000.00", applied: "0.00" })).toMatchObject({
      customerCredit: "0.00",
      undocumentedDebt: "0.00",
      openTotal: "1210.00",
    });
    expect(positionAfterReceipt(before, { total: "12000.00", applied: "1210.00" })).toMatchObject({
      customerCredit: "790.00",
      undocumentedDebt: "0.00",
    });
    expect(positionAfterReceipt(before, { total: "1210.00", applied: "1210.00" })).toMatchObject({
      undocumentedDebt: "10000.00",
      openTotal: "0.00",
    });
  });
});
