import { createHash } from "node:crypto";

import { businessDate, formatIsoDate } from "@/domain/dates";
import { t } from "@/i18n/es";

import { addDays } from "./dates";
import { findRequestIssues, type RequestIssue } from "./request";
import {
  ARCA_CONCEPT_PRODUCTS,
  ArcaUnavailableError,
  type ArcaMessage,
  type AuthorizationRequest,
  type AuthorizationResult,
  type InvoiceAuthorizer,
  type VoucherKey,
  type VoucherLookup,
} from "./types";

/**
 * Deterministic stand-in for ARCA, used by the demo and the tests. It numbers like ARCA
 * (last authorized + 1, error 10016 otherwise), checks dates and amounts like ARCA, and hands
 * out a fake CAE derived from the request.
 *
 * ARCA's side of the world lives in an injected `MockAuthorizerStore`, NOT in our documents:
 * what ARCA authorized is exactly what we may have failed to record (a lost answer), so
 * deriving "last authorized" from our own tables would make the mock agree with our bugs.
 */

/** What ARCA knows about one (point of sale, voucher type) sequence. */
export interface MockSequenceState {
  /** Last authorized number (0 when none). */
  lastNumber: number;
  /** Issue date of the last authorized voucher, "YYYY-MM-DD" (null when none). */
  lastIssueDate: string | null;
}

/** Handed to the work of `reserve`, while the sequence is locked. */
export interface MockReservation {
  /** The sequence as it is under the lock. */
  readonly sequence: MockSequenceState;
  /**
   * Stores the authorized voucher and advances the sequence to its number and date, in the
   * same transaction as the lock. At most once per reservation; `voucher.number` must be
   * `sequence.lastNumber + 1` (implementations throw otherwise).
   */
  save(voucher: VoucherLookup): Promise<void>;
}

/**
 * Persistence of the mock's ARCA-side state: one sequence per (point of sale, voucher type)
 * and the authorized vouchers themselves, so `getLastAuthorizedNumber` and `queryVoucher`
 * answer like ARCA would, also after a lost answer and after a restart.
 *
 * `createInMemoryMockStore` is the in-process implementation (tests, throwaway demos). A
 * DB-backed one (T11) keeps its own table (e.g. `arca_mock_vouchers`, unrelated to
 * `documents`) and implements `reserve` as one transaction that locks the sequence row
 * (`SELECT ... FOR UPDATE`, or an advisory lock on the key), runs `work`, and commits the
 * voucher together with the new last number/date; a throw in `work` rolls back.
 */
export interface MockAuthorizerStore {
  getSequence(key: VoucherKey): Promise<MockSequenceState>;
  getVoucher(key: VoucherKey & { number: number }): Promise<VoucherLookup | null>;
  /** Runs `work` holding the lock of that sequence; concurrent calls for one key queue up. */
  reserve<T>(key: VoucherKey, work: (reservation: MockReservation) => Promise<T>): Promise<T>;
}

function sequenceId(key: VoucherKey): string {
  return `${key.pointOfSale}:${key.voucherType}`;
}

function voucherId(key: VoucherKey & { number: number }): string {
  return `${key.pointOfSale}:${key.voucherType}:${key.number}`;
}

export interface InMemoryMockStore extends MockAuthorizerStore {
  /** Every voucher "ARCA" holds, in authorization order (tests). */
  listVouchers(): VoucherLookup[];
}

/** Store kept in this process only (tests, or a demo where losing numbering is fine). */
export function createInMemoryMockStore(): InMemoryMockStore {
  const sequences = new Map<string, MockSequenceState>();
  const vouchers = new Map<string, VoucherLookup>();
  const locks = new Map<string, Promise<unknown>>();

  const sequenceOf = (key: VoucherKey): MockSequenceState => {
    const state = sequences.get(sequenceId(key));
    return state ? { ...state } : { lastNumber: 0, lastIssueDate: null };
  };

  return {
    listVouchers: () => [...vouchers.values()].map((voucher) => ({ ...voucher })),
    getSequence: async (key) => sequenceOf(key),
    getVoucher: async (key) => {
      const voucher = vouchers.get(voucherId(key));
      return voucher ? { ...voucher } : null;
    },
    reserve: <T>(key: VoucherKey, work: (reservation: MockReservation) => Promise<T>): Promise<T> => {
      const id = sequenceId(key);
      const run = async (): Promise<T> => {
        const sequence = sequenceOf(key);
        let saved = false;
        return work({
          sequence,
          save: async (voucher) => {
            if (saved) throw new Error("MockReservation.save called twice");
            if (
              voucher.pointOfSale !== key.pointOfSale ||
              voucher.voucherType !== key.voucherType ||
              voucher.number !== sequence.lastNumber + 1
            ) {
              throw new Error(`MockReservation.save: voucher ${voucherId(voucher)} does not follow ${id}:${sequence.lastNumber}`);
            }
            saved = true;
            vouchers.set(voucherId(voucher), { ...voucher });
            sequences.set(id, { lastNumber: voucher.number, lastIssueDate: voucher.issueDate });
          },
        });
      };
      const previous = locks.get(id) ?? Promise.resolve();
      const next = previous.then(run, run);
      locks.set(id, next);
      return next;
    },
  };
}

/**
 * Failure injection (env `ARCA_MOCK_FAIL` or the `failure` option):
 * - `unavailable`: every call fails as if ARCA were down (authorize returns "unavailable",
 *   the queries throw `ArcaUnavailableError`).
 * - `rejected`: every authorize is rejected.
 * - `flaky:<n>`: the first n authorize calls return "unavailable" without authorizing.
 * - `lost_response:<n>`: the first n authorize calls DO authorize (and use the number) but
 *   answer "unavailable", as when the answer is lost on the way back; exercises the
 *   "query before retrying" rule of DECISIONES 30.
 */
export type MockFailure =
  | { mode: "none" }
  | { mode: "unavailable" }
  | { mode: "rejected" }
  | { mode: "flaky"; calls: number }
  | { mode: "lost_response"; calls: number };

export function parseMockFailure(value: string | undefined): MockFailure {
  const text = value?.trim() ?? "";
  if (text === "" || text === "none") return { mode: "none" };
  if (text === "unavailable" || text === "rejected") return { mode: text };
  const match = /^(flaky|lost_response):(\d+)$/.exec(text);
  if (match) {
    return { mode: match[1] as "flaky" | "lost_response", calls: Number(match[2]) };
  }
  throw new Error(
    `ARCA_MOCK_FAIL="${text}" is not valid. Use unavailable, rejected, flaky:<n> or lost_response:<n>.`,
  );
}

export interface MockAuthorizerOptions {
  store?: MockAuthorizerStore;
  failure?: MockFailure;
  /** Days between the issue date and the CAE due date. ARCA gives 10 for products. */
  caeValidityDays?: number;
  /** Clock for the ±5 days rule (tests). Default: the real clock, read on every call. */
  now?: () => Date;
}

/** Codes of the mock. 10016 is ARCA's; the rest are mock-only (9xxxx). */
const ISSUE_CODES: Record<RequestIssue, number> = {
  total_mismatch: 90001,
  net_mismatch: 90002,
  vat_total_mismatch: 90003,
  vat_line_mismatch: 90004,
  class_a_requires_cuit: 90005,
  receptor_condition_invalid: 90006,
  associated_voucher_required: 90007,
  associated_voucher_invalid: 90008,
  invoice_with_associated_voucher: 90009,
  invalid_doc_number: 90010,
};
/** ARCA's "número o fecha del comprobante no se corresponde con el próximo a autorizar". */
export const MOCK_SEQUENCE_ERROR_CODE = 10016;
export const MOCK_INJECTED_REJECTION_CODE = 99999;
/** For products (concepto 1) ARCA accepts an issue date up to 5 days before or after today. */
export const PRODUCTS_ISSUE_DATE_WINDOW_DAYS = 5;

/** Fake CAE: "7" + 13 digits of a SHA-256 of the request. Same request, same CAE. */
export function mockCae(request: AuthorizationRequest): string {
  const hash = createHash("sha256").update(JSON.stringify(request)).digest("hex");
  const digits = (BigInt(`0x${hash}`) % BigInt(10) ** BigInt(13)).toString().padStart(13, "0");
  return `7${digits}`;
}

function daysBetween(fromIsoDate: string, toIsoDate: string): number {
  const toUtc = (iso: string) => {
    const [year, month, day] = iso.split("-").map(Number) as [number, number, number];
    return Date.UTC(year, month - 1, day);
  };
  return Math.round((toUtc(toIsoDate) - toUtc(fromIsoDate)) / 86_400_000);
}

export class MockInvoiceAuthorizer implements InvoiceAuthorizer {
  readonly mode = "mock" as const;
  private readonly store: MockAuthorizerStore;
  private readonly failure: MockFailure;
  private readonly caeValidityDays: number;
  private readonly now: () => Date;
  private authorizeCalls = 0;

  constructor(options: MockAuthorizerOptions = {}) {
    this.store = options.store ?? createInMemoryMockStore();
    this.failure = options.failure ?? { mode: "none" };
    this.caeValidityDays = options.caeValidityDays ?? 10;
    this.now = options.now ?? (() => new Date());
  }

  private failIfDown(): void {
    if (this.failure.mode === "unavailable") {
      throw new ArcaUnavailableError("mock_failure", "ARCA_MOCK_FAIL=unavailable");
    }
  }

  async getLastAuthorizedNumber(key: VoucherKey): Promise<number> {
    this.failIfDown();
    return (await this.store.getSequence({ pointOfSale: key.pointOfSale, voucherType: key.voucherType }))
      .lastNumber;
  }

  async queryVoucher(key: VoucherKey & { number: number }): Promise<VoucherLookup | null> {
    this.failIfDown();
    return this.store.getVoucher(key);
  }

  async authorize(request: AuthorizationRequest): Promise<AuthorizationResult> {
    // Malformed requests are programmer errors and throw before any failure is simulated.
    const issues = findRequestIssues(request);
    this.authorizeCalls += 1;
    const call = this.authorizeCalls;
    const { failure } = this;

    if (failure.mode === "unavailable" || (failure.mode === "flaky" && call <= failure.calls)) {
      return { status: "unavailable", reason: "mock_failure", detail: "ARCA_MOCK_FAIL" };
    }
    if (failure.mode === "rejected") {
      return {
        status: "rejected",
        errors: [{ code: MOCK_INJECTED_REJECTION_CODE, message: t("arca.mockErrors.injected") }],
        observations: [],
      };
    }

    const key: VoucherKey = { pointOfSale: request.pointOfSale, voucherType: request.voucherType };
    // "Today" is read now, at call time, never cached.
    const today = businessDate(this.now());
    return this.store.reserve<AuthorizationResult>(key, async ({ sequence, save }) => {
      const errors: ArcaMessage[] = issues.map((issue) => ({
        code: ISSUE_CODES[issue],
        message: t(`arca.mockErrors.${issue}`),
      }));
      const sequenceErrors: ArcaMessage[] = [];
      if (request.number !== sequence.lastNumber + 1) {
        sequenceErrors.push({
          code: MOCK_SEQUENCE_ERROR_CODE,
          message: t("arca.mockErrors.number_out_of_sequence", { expected: sequence.lastNumber + 1 }),
        });
      }
      if (sequence.lastIssueDate !== null && request.issueDate < sequence.lastIssueDate) {
        sequenceErrors.push({
          code: MOCK_SEQUENCE_ERROR_CODE,
          message: t("arca.mockErrors.issue_date_before_last", {
            date: formatIsoDate(request.issueDate),
            last: formatIsoDate(sequence.lastIssueDate),
          }),
        });
      }
      if (
        request.concept === ARCA_CONCEPT_PRODUCTS &&
        Math.abs(daysBetween(today, request.issueDate)) > PRODUCTS_ISSUE_DATE_WINDOW_DAYS
      ) {
        sequenceErrors.push({
          code: MOCK_SEQUENCE_ERROR_CODE,
          message: t("arca.mockErrors.issue_date_out_of_range", {
            date: formatIsoDate(request.issueDate),
            today: formatIsoDate(today),
            days: PRODUCTS_ISSUE_DATE_WINDOW_DAYS,
          }),
        });
      }
      errors.unshift(...sequenceErrors);
      if (errors.length > 0) return { status: "rejected", errors, observations: [] };

      const cae = mockCae(request);
      const caeDueDate = addDays(request.issueDate, this.caeValidityDays);
      await save({
        voucherType: request.voucherType,
        pointOfSale: request.pointOfSale,
        number: request.number,
        issueDate: request.issueDate,
        customerDocType: request.customer.docType,
        customerDocNumber: request.customer.docNumber,
        total: request.amounts.total,
        netTaxed: request.amounts.netTaxed,
        vat: request.amounts.vat,
        cae,
        caeDueDate,
      });

      if (failure.mode === "lost_response" && call <= failure.calls) {
        return { status: "unavailable", reason: "mock_failure", detail: "lost_response" };
      }
      return { status: "authorized", cae, caeDueDate, number: request.number, observations: [] };
    });
  }
}

export function createMockAuthorizer(options: MockAuthorizerOptions = {}): MockInvoiceAuthorizer {
  return new MockInvoiceAuthorizer(options);
}
