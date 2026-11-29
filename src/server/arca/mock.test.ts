import { describe, expect, it } from "vitest";

import { calculateDocumentTotals } from "@/domain/totals";

import { isSameVoucher } from "./match";
import {
  createInMemoryMockStore,
  createMockAuthorizer,
  mockCae,
  MOCK_SEQUENCE_ERROR_CODE,
  parseMockFailure,
  type MockAuthorizerOptions,
} from "./mock";
import { buildAuthorizationRequest, type AuthorizationDocumentInput } from "./request";
import { TEST_ISSUER_CUIT } from "./test-support";
import { ArcaUnavailableError, type AuthorizationRequest } from "./types";

const totals = calculateDocumentTotals([{ quantity: "4", unitPrice: "12500.00", vatRate: "21" }]);
/** 12:00 in Argentina on 2026-11-29. */
const NOW = new Date("2026-11-29T15:00:00Z");
const KEY = { pointOfSale: 2, voucherType: 6 } as const;

function invoice(number: number, overrides: Partial<AuthorizationDocumentInput> = {}): AuthorizationRequest {
  return buildAuthorizationRequest({
    kind: "invoice",
    letter: "B",
    pointOfSale: 2,
    number,
    issueDate: "2026-11-29",
    customer: { vatCondition: "final_consumer", docType: null, docNumber: null },
    totals,
    ...overrides,
  });
}

function mock(options: MockAuthorizerOptions = {}) {
  return createMockAuthorizer({ now: () => NOW, ...options });
}

describe("MockInvoiceAuthorizer", () => {
  it("numbers like ARCA: last + 1 per point of sale and type", async () => {
    const authorizer = mock();
    expect(await authorizer.getLastAuthorizedNumber(KEY)).toBe(0);

    const first = await authorizer.authorize(invoice(1));
    expect(first).toMatchObject({ status: "authorized", number: 1, caeDueDate: "2026-12-09", observations: [] });
    expect(await authorizer.getLastAuthorizedNumber(KEY)).toBe(1);
    // Other types and points of sale have their own sequence.
    expect(await authorizer.getLastAuthorizedNumber({ pointOfSale: 2, voucherType: 1 })).toBe(0);
    expect(await authorizer.getLastAuthorizedNumber({ pointOfSale: 3, voucherType: 6 })).toBe(0);

    const repeated = await authorizer.authorize(invoice(1));
    expect(repeated.status).toBe("rejected");
    if (repeated.status === "rejected") {
      expect(repeated.errors[0]).toEqual({
        code: MOCK_SEQUENCE_ERROR_CODE,
        message: "El número del comprobante no se corresponde con el próximo a autorizar (2).",
      });
    }
    expect((await authorizer.authorize(invoice(3))).status).toBe("rejected");
    expect((await authorizer.authorize(invoice(2))).status).toBe("authorized");
  });

  it("serializes concurrent requests for the same number: only one wins", async () => {
    const store = createInMemoryMockStore();
    const authorizer = mock({ store });
    const results = await Promise.all([authorizer.authorize(invoice(1)), authorizer.authorize(invoice(1))]);
    expect(results.map((result) => result.status).sort()).toEqual(["authorized", "rejected"]);
    expect(store.listVouchers()).toHaveLength(1);
  });

  it("gives a reproducible, clearly fake 14-digit CAE", async () => {
    const a = await mock().authorize(invoice(1));
    const b = await mock().authorize(invoice(1));
    expect(a.status === "authorized" && b.status === "authorized").toBe(true);
    if (a.status === "authorized" && b.status === "authorized") {
      expect(a.cae).toMatch(/^7\d{13}$/);
      expect(a.cae).toBe(b.cae);
      expect(a.cae).toBe(mockCae(invoice(1)));
    }
    expect(mockCae(invoice(2))).not.toBe(mockCae(invoice(1)));
  });

  it("keeps ARCA's state in the store: numbering and vouchers survive a restart", async () => {
    const store = createInMemoryMockStore();
    // The answer is lost AND the process restarts: only "ARCA" (the store) knows.
    expect((await mock({ store, failure: { mode: "lost_response", calls: 1 } }).authorize(invoice(1))).status).toBe(
      "unavailable",
    );
    const afterRestart = mock({ store });
    expect(await afterRestart.getLastAuthorizedNumber(KEY)).toBe(1);
    expect(await afterRestart.queryVoucher({ ...KEY, number: 1 })).toMatchObject({
      number: 1,
      total: "60500.00",
      cae: mockCae(invoice(1)),
    });
    expect((await afterRestart.authorize(invoice(2))).status).toBe("authorized");
  });

  it("answers queryVoucher for authorized vouchers and null otherwise", async () => {
    const authorizer = mock();
    const result = await authorizer.authorize(invoice(1));
    const found = await authorizer.queryVoucher({ ...KEY, number: 1 });
    expect(found).toEqual({
      voucherType: 6,
      pointOfSale: 2,
      number: 1,
      issueDate: "2026-11-29",
      customerDocType: 99,
      customerDocNumber: "0",
      total: "60500.00",
      netTaxed: "50000.00",
      vat: "10500.00",
      cae: result.status === "authorized" ? result.cae : "",
      caeDueDate: "2026-12-09",
    });
    expect(await authorizer.queryVoucher({ ...KEY, number: 2 })).toBeNull();
  });

  it("rejects what ARCA would reject", async () => {
    const authorizer = mock();
    const good = invoice(1);
    const cases: [AuthorizationRequest, number][] = [
      [{ ...good, amounts: { ...good.amounts, total: "60500.01" } }, 90001],
      [{ ...good, vat: [{ ...good.vat[0]!, amount: "10600.00" }], amounts: { ...good.amounts, vat: "10600.00", total: "60600.00" } }, 90004],
      // Letter A to a consumer without CUIT (bypassing the builder).
      [{ ...good, voucherType: 1 }, 90005],
      // Credit note without the invoice it reverts.
      [{ ...good, voucherType: 8 }, 90007],
    ];
    for (const [request, code] of cases) {
      const result = await authorizer.authorize(request);
      expect(result.status).toBe("rejected");
      if (result.status === "rejected") {
        expect(result.errors.map((error) => error.code)).toContain(code);
        expect(result.errors.every((error) => error.message.length > 0)).toBe(true);
      }
    }
    // Rejections do not consume numbers.
    expect(await authorizer.getLastAuthorizedNumber(KEY)).toBe(0);
  });

  it("authorizes a credit note with its associated invoice", async () => {
    const authorizer = mock();
    const credit = invoice(1, {
      kind: "credit_note",
      associatedVoucher: {
        kind: "invoice",
        letter: "B",
        pointOfSale: 2,
        number: 10,
        issueDate: "2026-11-20",
        issuerCuit: TEST_ISSUER_CUIT,
      },
    });
    expect((await authorizer.authorize(credit)).status).toBe("authorized");
  });

  it("throws for malformed requests (programmer errors)", async () => {
    const authorizer = mock();
    await expect(authorizer.authorize({ ...invoice(1), number: 1.5 })).rejects.toThrow(/number/);
    await expect(
      authorizer.authorize({ ...invoice(1), amounts: { ...invoice(1).amounts, total: "abc" } }),
    ).rejects.toThrow(/amount/);
  });
});

describe("issue date rules (ARCA 10016)", () => {
  it("rejects a date earlier than the last authorized one of that sequence", async () => {
    let now = NOW;
    const authorizer = mock({ now: () => now });
    expect((await authorizer.authorize(invoice(1, { issueDate: "2026-11-29" }))).status).toBe("authorized");
    const earlier = await authorizer.authorize(invoice(2, { issueDate: "2026-11-28" }));
    expect(earlier).toEqual({
      status: "rejected",
      errors: [
        {
          code: MOCK_SEQUENCE_ERROR_CODE,
          message: "La fecha del comprobante (28/11/2026) es anterior a la del último comprobante autorizado (29/11/2026).",
        },
      ],
      observations: [],
    });
    // Same day and later days are fine; another sequence is not affected.
    expect((await authorizer.authorize(invoice(2, { issueDate: "2026-11-29" }))).status).toBe("authorized");
    now = new Date("2026-12-01T15:00:00Z");
    expect((await authorizer.authorize(invoice(3, { issueDate: "2026-12-01" }))).status).toBe("authorized");
    expect(
      (await authorizer.authorize(invoice(1, { issueDate: "2026-11-28", pointOfSale: 5 }))).status,
    ).toBe("authorized");
  });

  it("products: the date must be within 5 days of today (Argentina), read at call time", async () => {
    let now = NOW;
    const authorizer = mock({ now: () => now });
    const outOfRange = await authorizer.authorize(invoice(1, { issueDate: "2026-11-23" }));
    expect(outOfRange).toEqual({
      status: "rejected",
      errors: [
        {
          code: MOCK_SEQUENCE_ERROR_CODE,
          message: "La fecha del comprobante (23/11/2026) no puede estar a más de 5 días de hoy (29/11/2026).",
        },
      ],
      observations: [],
    });
    expect((await authorizer.authorize(invoice(1, { issueDate: "2026-12-05" }))).status).toBe("rejected");
    expect((await authorizer.authorize(invoice(1, { issueDate: "2026-11-24" }))).status).toBe("authorized");
    expect((await authorizer.authorize(invoice(2, { issueDate: "2026-12-04" }))).status).toBe("authorized");

    // A pending voucher retried days later with its original date is rejected: T11 re-dates it.
    now = new Date("2026-12-10T15:00:00Z");
    expect((await authorizer.authorize(invoice(3, { issueDate: "2026-12-04" }))).status).toBe("rejected");
    expect((await authorizer.authorize(invoice(3, { issueDate: "2026-12-10" }))).status).toBe("authorized");
    // 04:00 UTC is 01:00 of the 11th in Argentina: "today" is the 11th, so +5 is the 16th.
    now = new Date("2026-12-11T04:00:00Z");
    expect((await authorizer.authorize(invoice(4, { issueDate: "2026-12-16" }))).status).toBe("authorized");
  });

  it("uses the real clock by default, read on every call", async () => {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }).format(new Date());
    const authorizer = createMockAuthorizer();
    expect((await authorizer.authorize(invoice(1, { issueDate: today }))).status).toBe("authorized");
  });
});

describe("retry after a lost answer (contract of InvoiceAuthorizer)", () => {
  it("a blind retry with getLast()+1 makes ARCA hold TWO invoices for one sale", async () => {
    const store = createInMemoryMockStore();
    const authorizer = mock({ store, failure: { mode: "lost_response", calls: 1 } });
    const attempt = invoice(1);
    expect((await authorizer.authorize(attempt)).status).toBe("unavailable");

    // WRONG: ask for the last number and send the same sale again as last + 1.
    const last = await authorizer.getLastAuthorizedNumber(KEY);
    expect(last).toBe(1);
    expect((await authorizer.authorize(invoice(last + 1))).status).toBe("authorized");
    expect(store.listVouchers().map((voucher) => voucher.number)).toEqual([1, 2]);
    expect(store.listVouchers().every((voucher) => voucher.total === "60500.00")).toBe(true);
  });

  it("the correct flow queries the attempted number first, finds it and does not re-send", async () => {
    const store = createInMemoryMockStore();
    const authorizer = mock({ store, failure: { mode: "lost_response", calls: 1 } });
    // (a) the caller persisted `attempt` before sending.
    const attempt = invoice(1);
    expect((await authorizer.authorize(attempt)).status).toBe("unavailable");

    // (b) query the attempted number before anything else.
    const found = await authorizer.queryVoucher({ ...KEY, number: attempt.number });
    expect(found).not.toBeNull();
    expect(isSameVoucher(found!, attempt)).toBe(true);
    expect(found!.cae).toBe(mockCae(attempt));
    expect(store.listVouchers()).toHaveLength(1);
  });

  it("a re-send of an authorized number is rejected (10016): that alone never allows voiding", async () => {
    const authorizer = mock({ failure: { mode: "lost_response", calls: 1 } });
    const attempt = invoice(1);
    expect((await authorizer.authorize(attempt)).status).toBe("unavailable");
    const resend = await authorizer.authorize(attempt);
    expect(resend).toMatchObject({ status: "rejected", errors: [{ code: MOCK_SEQUENCE_ERROR_CODE }] });
    // ...because ARCA does have it.
    expect(await authorizer.queryVoucher({ ...KEY, number: 1 })).not.toBeNull();
  });
});

describe("in-memory store", () => {
  it("save only accepts the next number of the reserved sequence, once", async () => {
    const store = createInMemoryMockStore();
    const voucher = {
      ...KEY,
      number: 1,
      issueDate: "2026-11-29",
      customerDocType: 99,
      customerDocNumber: "0",
      total: "1.00",
      netTaxed: "1.00",
      vat: "0.00",
      cae: "70000000000001",
      caeDueDate: "2026-12-09",
    };
    await expect(store.reserve(KEY, ({ save }) => save({ ...voucher, number: 2 }))).rejects.toThrow(/does not follow/);
    await expect(
      store.reserve(KEY, async ({ save }) => {
        await save(voucher);
        await save(voucher);
      }),
    ).rejects.toThrow(/twice/);
    expect(await store.getSequence(KEY)).toEqual({ lastNumber: 1, lastIssueDate: "2026-11-29" });
    // A failed reservation does not block the next one.
    expect(await store.reserve(KEY, async ({ sequence }) => sequence.lastNumber)).toBe(1);
  });
});

describe("failure injection", () => {
  it("parses ARCA_MOCK_FAIL", () => {
    expect(parseMockFailure(undefined)).toEqual({ mode: "none" });
    expect(parseMockFailure("")).toEqual({ mode: "none" });
    expect(parseMockFailure("unavailable")).toEqual({ mode: "unavailable" });
    expect(parseMockFailure("rejected")).toEqual({ mode: "rejected" });
    expect(parseMockFailure("flaky:2")).toEqual({ mode: "flaky", calls: 2 });
    expect(parseMockFailure("lost_response:1")).toEqual({ mode: "lost_response", calls: 1 });
    expect(() => parseMockFailure("sometimes")).toThrow(/ARCA_MOCK_FAIL/);
  });

  it("unavailable: authorize answers unavailable and the queries throw", async () => {
    const authorizer = mock({ failure: { mode: "unavailable" } });
    expect(await authorizer.authorize(invoice(1))).toMatchObject({ status: "unavailable", reason: "mock_failure" });
    await expect(authorizer.getLastAuthorizedNumber(KEY)).rejects.toBeInstanceOf(ArcaUnavailableError);
    await expect(authorizer.queryVoucher({ ...KEY, number: 1 })).rejects.toBeInstanceOf(ArcaUnavailableError);
  });

  it("rejected: every authorize is rejected", async () => {
    const authorizer = mock({ failure: { mode: "rejected" } });
    const result = await authorizer.authorize(invoice(1));
    expect(result).toMatchObject({ status: "rejected", errors: [{ code: 99999 }] });
    expect(await authorizer.getLastAuthorizedNumber(KEY)).toBe(0);
  });

  it("flaky:n: the first n calls are unavailable and do not use the number", async () => {
    const authorizer = mock({ failure: { mode: "flaky", calls: 2 } });
    expect((await authorizer.authorize(invoice(1))).status).toBe("unavailable");
    expect((await authorizer.authorize(invoice(1))).status).toBe("unavailable");
    expect(await authorizer.queryVoucher({ ...KEY, number: 1 })).toBeNull();
    expect((await authorizer.authorize(invoice(1))).status).toBe("authorized");
  });
});
