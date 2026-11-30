import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";

import { businessDate } from "@/domain/dates";
import { DomainError } from "@/domain/errors";
import { toDecimal, toMoneyString } from "@/domain/money";
import { calculateDocumentTotals } from "@/domain/totals";
import type { CustomerDocType, InvoiceLetter, PaymentTerm, VatCondition } from "@/domain/types";
import { arcaVoucherType } from "@/server/arca/codes";
import { isSameVoucher } from "@/server/arca/match";
import {
  type AssociatedDocumentInput,
  type AuthorizationDocumentInput,
  buildAuthorizationRequest,
} from "@/server/arca/request";
import {
  ARCA_DOC_TYPES,
  ARCA_RECEPTOR_VAT_CONDITIONS,
  ArcaRequestError,
  ArcaUnavailableError,
  type ArcaMessage,
  type AuthorizationRequest,
  type AuthorizationResult,
  type InvoiceAuthorizer,
  type UnavailableReason,
  type VoucherKey,
  type VoucherLookup,
} from "@/server/arca/types";
import { serverNow } from "@/server/clock";
import {
  accountMovements,
  customers,
  documentAuthorizationAttempts,
  documentItems,
  documents,
  fiscalSequenceLeases,
} from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { type Actor, writeAudit } from "../audit";
import { getCompanySettings } from "../company";

import { markVoided } from "./lifecycle";
import {
  DOCUMENT_ENTITY,
  type DocumentRow,
  lockChain,
  movementsWrittenByCaller,
} from "./write";

// ---------------------------------------------------------------------------------------------
// Authorization machinery shared by invoices and credit notes (T11). The caller contract of
// `InvoiceAuthorizer` (src/server/arca/types.ts, docs/ARCA.md (a)-(f)) is implemented here:
//
// - (f) everything that asks ARCA for a number or a CAE of a (point of sale, voucher type) runs
//   holding the lease of that sequence (`withSequenceLease`), across processes;
// - (a) the attempted number, date and the whole request are committed (attempt row with
//   outcome `sent`) BEFORE `authorize`, and the answer is written in a second transaction;
// - (b)(d) before taking a new number, every attempt of the sequence whose answer is unknown
//   (`sent` or `unavailable`, not verified) is checked with `queryVoucher` + `isSameVoucher`:
//   ours -> adopt its CAE, never re-send; someone else's or absent -> release the number;
// - (c) a `rejected` answer to a FIRST send of a number voids the document (every earlier
//   unknown attempt was verified before the send); a rejection of a number that had been sent
//   before (or an ARCA 10016) is confirmed with `queryVoucher` first: ours -> adopt, absent ->
//   void, ARCA unreachable -> stays pending with an unknown re-check row;
// - (e) every send is dated on the day it is sent.
//
// Hardening (DECISIONES 58-60): the lease is renewed right before every external call and
// checked again inside the prepare and answer transactions; an answer that arrives after
// someone else resolved its attempt is reconciled instead of applied; a number marked "absent"
// in this pass that `getLastAuthorizedNumber` now covers is looked up again; a failure while
// finalizing ANOTHER document is recorded on it and does not stop the current one.
//
// The log `document_authorization_attempts` is append-only for the attempt itself and for its
// verification (trigger), so a second lookup of a number is a NEW row ("re-check"): outcome
// `unavailable`, the same number / date / request as the attempt it re-checks, `detail`
// starting with `recheck`, and either a verification (what the second lookup said) or none
// (unknown: the next reconciliation looks it up). Nothing was sent for a re-check row.
// ---------------------------------------------------------------------------------------------

export const INVOICES = movementsWrittenByCaller("invoices");

export type FiscalType = "invoice" | "credit_note";

/** What identifies an ARCA sequence on our side. */
export interface FiscalKey {
  type: FiscalType;
  letter: InvoiceLetter;
  pointOfSale: number;
}

export function voucherKeyOf(key: FiscalKey): VoucherKey {
  return { pointOfSale: key.pointOfSale, voucherType: arcaVoucherType(key.type, key.letter) };
}

/** A fiscal document that has just been authorized, for `InvoicingOptions.onAuthorized`. */
export interface AuthorizedFiscalDocument {
  id: number;
  type: FiscalType;
  letter: InvoiceLetter;
  pointOfSale: number;
  number: number;
  date: string;
  customerId: number;
  total: string;
  originId: number | null;
  paymentTerm: PaymentTerm | null;
  isStockpile: boolean;
  returnsGoods: boolean;
}

/** Runs inside the transaction that authorizes a fiscal document. */
export type InvoicingHook = (tx: Db, document: AuthorizedFiscalDocument, actor: Actor) => Promise<void>;

export interface InvoicingOptions {
  /** Clock for the business date of each send (tests). Default: `serverNow` (the real clock). */
  now?: () => Date;
  /**
   * EXTRA hook of this call, run after the registered ones (`registerInvoicingHook`), inside
   * the transaction that authorizes a document (status, CAE and its current account movement).
   * Business hooks (cash receipt, stock return, stockpile) belong in the registry, which runs
   * on EVERY authorization path; this one runs only when the document is authorized by this
   * call (directly, by its retry, or by an adoption during this call's reconciliation). A
   * throw rolls the authorization back... but ARCA already authorized it: the document stays
   * `pending_cae` and the next retry adopts the CAE again (nothing is re-sent).
   */
  onAuthorized?: InvoicingHook;
  /**
   * `issueInvoice` only (T12, "facturar y entregar"): runs inside the transaction that creates
   * the `pending_cae` invoice, with its id, before anything is asked to ARCA. A throw rolls the
   * creation back (nothing is written, nothing is sent).
   */
  onCreated?: (tx: Db, documentId: number, actor: Actor) => Promise<void>;
}

export interface FiscalContext {
  authorizer: InvoiceAuthorizer;
  actor: Actor;
  now: () => Date;
  onAuthorized: InvoicingOptions["onAuthorized"];
}

export function fiscalContext(
  authorizer: InvoiceAuthorizer,
  actor: Actor,
  options: InvoicingOptions = {},
): FiscalContext {
  return {
    authorizer,
    actor,
    // The real clock, or the seed's simulated one (src/server/clock.ts, DECISIONES 85).
    now: options.now ?? serverNow,
    onAuthorized: options.onAuthorized,
  };
}

/**
 * Who makes an attempt, written on every `document_authorization_attempts` row (T17, migration
 * 0005, DECISIONES 65): the PDF DEMO legend reads it instead of inferring it.
 */
function authorizerColumns(ctx: FiscalContext) {
  const real = ctx.authorizer.mode === "real";
  return {
    authorizer: ctx.authorizer.mode,
    environment: real ? (ctx.authorizer.environment ?? null) : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Hooks registry: what runs on EVERY authorization of a fiscal document.
// ---------------------------------------------------------------------------------------------

const invoicingHooks = new Map<string, InvoicingHook>();

/**
 * Registers a hook that runs inside the transaction of EVERY authorization (direct answer,
 * retry, `retryAllPending`, adoption of a lost answer during another document's
 * reconciliation), in registration order, before the per-call `InvoicingOptions.onAuthorized`.
 * Idempotent by name: registering a name again replaces its hook and keeps its position.
 * Registrations happen at module load of the documents index (`./hook-registrations`), so
 * server actions, scripts and tests get them by importing the service.
 */
export function registerInvoicingHook(name: string, hook: InvoicingHook): void {
  if (name.trim() === "") throw new Error("registerInvoicingHook: empty name");
  invoicingHooks.set(name, hook);
}

/** Names of the registered hooks, in the order they run. */
export function registeredInvoicingHooks(): string[] {
  return [...invoicingHooks.keys()];
}

/** Removes one registered hook (tests that register their own). */
export function unregisterInvoicingHook(name: string): void {
  invoicingHooks.delete(name);
}

/** Tests only: forget every registered hook (including the business ones of the index). */
export function resetInvoicingHooks(): void {
  invoicingHooks.clear();
}

/**
 * Whether `hook` is registered. A registered hook passed again as a per-call hook (old callers
 * passing `cashReceiptHook`, or `composeInvoicingHooks` of it) is skipped there, so it never
 * runs twice in one authorization.
 */
export function isRegisteredInvoicingHook(hook: InvoicingHook): boolean {
  for (const registered of invoicingHooks.values()) if (registered === hook) return true;
  return false;
}

async function runAuthorizedHooks(tx: Db, document: AuthorizedFiscalDocument, ctx: FiscalContext): Promise<void> {
  for (const hook of [...invoicingHooks.values()]) await hook(tx, document, ctx.actor);
  const extra = ctx.onAuthorized;
  if (extra !== undefined && !isRegisteredInvoicingHook(extra)) await extra(tx, document, ctx.actor);
}

// ---------------------------------------------------------------------------------------------
// Sequence lease (contract (f)).
// ---------------------------------------------------------------------------------------------

/**
 * Minimum time a lease lasts if its holder dies without releasing it. The holder renews it
 * right before every external call, for `sequenceLeaseSecondsFor(authorizer)`.
 */
export const SEQUENCE_LEASE_SECONDS = 300;
/** Added to twice the authorizer's worst call when deriving the lease (DB work around it). */
export const SEQUENCE_LEASE_MARGIN_SECONDS = 60;
/** How long a caller waits for a busy sequence before giving up (`fiscal_sequence_busy`). */
export const SEQUENCE_LEASE_WAIT_MS = 60_000;

/**
 * Lease duration for an authorizer: `max(300 s, 2 x maxCallMs + 60 s)`. The lease is renewed
 * right before each call, so it must outlive ONE call (its worst case is the authorizer's
 * `maxCallMs`: for the real client 4 x ARCA_TIMEOUT_MS, two rounds of WSAA login + WSFE call)
 * with room to spare; a live holder then never loses it in flight.
 */
export function sequenceLeaseSecondsFor(authorizer?: Pick<InvoiceAuthorizer, "maxCallMs">): number {
  const callMs = authorizer?.maxCallMs ?? 0;
  return Math.max(SEQUENCE_LEASE_SECONDS, Math.ceil((2 * callMs) / 1000) + SEQUENCE_LEASE_MARGIN_SECONDS);
}

interface SequenceLease {
  key: VoucherKey;
  holder: string;
  seconds: number;
}

/** Leases held by the current async flow (set by `withSequenceLease`). */
const heldLeases = new AsyncLocalStorage<readonly SequenceLease[]>();

function currentLease(key: FiscalKey): SequenceLease {
  const voucherKey = voucherKeyOf(key);
  const lease = heldLeases
    .getStore()
    ?.find((held) => held.key.pointOfSale === voucherKey.pointOfSale && held.key.voucherType === voucherKey.voucherType);
  if (lease === undefined) {
    throw new Error(`Sequence ${voucherKey.pointOfSale}/${voucherKey.voucherType}: call it inside withSequenceLease`);
  }
  return lease;
}

function leaseWhere(lease: SequenceLease) {
  return and(
    eq(fiscalSequenceLeases.pointOfSale, lease.key.pointOfSale),
    eq(fiscalSequenceLeases.voucherType, lease.key.voucherType),
    eq(fiscalSequenceLeases.holder, lease.holder),
    sql`${fiscalSequenceLeases.expiresAt} > now()`,
  );
}

/**
 * Extends the lease if we still hold it (same holder, not expired) and says whether we do.
 * Inside a transaction the UPDATE also locks the lease row until commit, so nobody can take
 * it over between the check and the commit.
 */
async function extendLease(db: Db, lease: SequenceLease): Promise<boolean> {
  const rows = await db
    .update(fiscalSequenceLeases)
    .set({ expiresAt: sql`now() + make_interval(secs => ${lease.seconds})` })
    .where(leaseWhere(lease))
    .returning({ holder: fiscalSequenceLeases.holder });
  return rows.length === 1;
}

/** Renews the lease right before an external call; `fiscal_sequence_busy` when lost. */
async function renewLease(db: Db, lease: SequenceLease): Promise<void> {
  if (!(await extendLease(db, lease))) throw new DomainError("fiscal_sequence_busy");
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function tryAcquireLease(db: Db, key: VoucherKey, holder: string, seconds: number): Promise<boolean> {
  const rows = await db
    .insert(fiscalSequenceLeases)
    .values({
      pointOfSale: key.pointOfSale,
      voucherType: key.voucherType,
      holder,
      expiresAt: sql`now() + make_interval(secs => ${seconds})`,
    })
    .onConflictDoUpdate({
      target: [fiscalSequenceLeases.pointOfSale, fiscalSequenceLeases.voucherType],
      set: { holder: sql`excluded.holder`, expiresAt: sql`excluded.expires_at`, createdAt: sql`now()` },
      setWhere: sql`${fiscalSequenceLeases.expiresAt} < now()`,
    })
    .returning({ holder: fiscalSequenceLeases.holder });
  return rows.length === 1 && rows[0]!.holder === holder;
}

async function releaseLease(db: Db, key: VoucherKey, holder: string): Promise<void> {
  await db
    .delete(fiscalSequenceLeases)
    .where(
      and(
        eq(fiscalSequenceLeases.pointOfSale, key.pointOfSale),
        eq(fiscalSequenceLeases.voucherType, key.voucherType),
        eq(fiscalSequenceLeases.holder, holder),
      ),
    );
}

/**
 * Runs `work` holding the lease of the ARCA sequence `key` for `seconds` (pass
 * `sequenceLeaseSecondsFor(authorizer)`; it is renewed before every external call). Must be
 * called OUTSIDE any transaction (it waits by polling, and `work` commits before calling the
 * authorizer). Throws `fiscal_sequence_busy` after `SEQUENCE_LEASE_WAIT_MS`.
 */
export async function withSequenceLease<T>(
  db: Db,
  key: FiscalKey,
  work: () => Promise<T>,
  seconds: number = SEQUENCE_LEASE_SECONDS,
): Promise<T> {
  const voucherKey = voucherKeyOf(key);
  const holder = randomUUID();
  const deadline = Date.now() + SEQUENCE_LEASE_WAIT_MS;
  let pause = 5;
  while (!(await tryAcquireLease(db, voucherKey, holder, seconds))) {
    if (Date.now() > deadline) throw new DomainError("fiscal_sequence_busy");
    await sleep(pause + Math.floor(Math.random() * pause));
    pause = Math.min(pause * 2, 200);
  }
  const lease: SequenceLease = { key: voucherKey, holder, seconds };
  try {
    return await heldLeases.run([...(heldLeases.getStore() ?? []), lease], work);
  } finally {
    await releaseLease(db, voucherKey, holder);
  }
}

// ---------------------------------------------------------------------------------------------
// The request of a document.
// ---------------------------------------------------------------------------------------------

/** Everything of the request except number and date, read from the stored document. */
export async function authorizationInputOf(
  db: Db,
  doc: DocumentRow,
): Promise<Omit<AuthorizationDocumentInput, "number" | "issueDate">> {
  if (doc.type !== "invoice" && doc.type !== "credit_note") {
    throw new Error(`Document ${doc.id} (${doc.type}) is not authorized by T11`);
  }
  if (doc.letter === "X") throw new Error(`Fiscal document ${doc.id} has letter X`);
  const [customerRow] = await db
    .select({
      vatCondition: customers.vatCondition,
      docType: customers.docType,
      docNumber: customers.docNumber,
    })
    .from(customers)
    .where(eq(customers.id, doc.customerId));
  if (customerRow === undefined) throw new DomainError("customer_not_found");
  let customer: AuthorizationDocumentInput["customer"] = customerRow;

  const items = await db
    .select({
      quantity: documentItems.quantity,
      unitPrice: documentItems.unitPrice,
      discountPct: documentItems.discountPct,
      vatRate: documentItems.vatRate,
    })
    .from(documentItems)
    .where(eq(documentItems.documentId, doc.id))
    .orderBy(asc(documentItems.id));
  const totals = calculateDocumentTotals(items);
  if (!toDecimal(totals.total).equals(doc.total)) {
    throw new Error(`Document ${doc.id}: stored total ${doc.total} differs from its items (${totals.total})`);
  }

  let associatedVoucher: AssociatedDocumentInput | null = null;
  if (doc.type === "credit_note") {
    if (doc.originId === null) throw new DomainError("fiscal_associated_voucher_required");
    const [origin] = await db.select().from(documents).where(eq(documents.id, doc.originId));
    if (
      origin === undefined ||
      origin.status !== "authorized" ||
      origin.number === null ||
      (origin.type !== "invoice" && origin.type !== "debit_note") ||
      origin.letter === "X"
    ) {
      throw new DomainError("fiscal_associated_voucher_required");
    }
    // The note goes to the same fiscal identity the invoice was authorized for, even if the
    // customer's VAT condition or document changed since (DECISIONES 58).
    customer = (await authorizedReceptorOf(db, origin.id, origin.number)) ?? customer;
    const company = await getCompanySettings(db);
    associatedVoucher = {
      kind: origin.type,
      letter: origin.letter,
      pointOfSale: origin.pointOfSale,
      number: origin.number,
      issueDate: origin.date,
      issuerCuit: company.taxId,
    };
  }

  return {
    kind: doc.type,
    letter: doc.letter,
    pointOfSale: doc.pointOfSale,
    customer,
    totals,
    associatedVoucher,
  };
}

const DOC_TYPE_OF_ARCA = new Map<number, CustomerDocType | null>([
  [ARCA_DOC_TYPES.cuit, "cuit"],
  [ARCA_DOC_TYPES.dni, "dni"],
  [ARCA_DOC_TYPES.none, null],
]);
const VAT_CONDITION_OF_ARCA = new Map<number, VatCondition>(
  Object.entries(ARCA_RECEPTOR_VAT_CONDITIONS).map(([condition, id]) => [id, condition as VatCondition]),
);

/**
 * Receptor (VAT condition, document type and number) of the request ARCA authorized for
 * document `documentId` under `number` (an attempt answered `authorized`, or verified `ours`),
 * back in our terms. Null when there is no such attempt (a document authorized before T11's
 * log, e.g. the seed) or its values do not map back.
 */
async function authorizedReceptorOf(
  db: Db,
  documentId: number,
  number: number,
): Promise<AuthorizationDocumentInput["customer"] | null> {
  const [row] = await db
    .select({ request: documentAuthorizationAttempts.request })
    .from(documentAuthorizationAttempts)
    .where(
      and(
        eq(documentAuthorizationAttempts.documentId, documentId),
        eq(documentAuthorizationAttempts.number, number),
        or(
          and(eq(documentAuthorizationAttempts.outcome, "authorized"), isNotNull(documentAuthorizationAttempts.cae)),
          eq(documentAuthorizationAttempts.verification, "ours"),
        ),
      ),
    )
    .orderBy(desc(documentAuthorizationAttempts.id))
    .limit(1);
  const receptor = (row?.request as AuthorizationRequest | null | undefined)?.customer;
  if (receptor === undefined) return null;
  const docType = DOC_TYPE_OF_ARCA.get(receptor.docType);
  const vatCondition = VAT_CONDITION_OF_ARCA.get(receptor.vatConditionId);
  if (docType === undefined || vatCondition === undefined) return null;
  return { vatCondition, docType, docNumber: docType === null ? null : receptor.docNumber };
}

/**
 * Throws what the request builder would throw for this document (`fiscal_customer_cuit_required`
 * for an A document to a customer without a valid CUIT, `invalid_cuit`, `invalid_dni`...), so the
 * transaction that creates it rolls back instead of leaving a document ARCA can never accept.
 */
export async function assertAuthorizable(db: Db, doc: DocumentRow, today: string): Promise<void> {
  buildAuthorizationRequest({ ...(await authorizationInputOf(db, doc)), number: 1, issueDate: today });
}

// ---------------------------------------------------------------------------------------------
// Attempts log.
// ---------------------------------------------------------------------------------------------

type AttemptRow = typeof documentAuthorizationAttempts.$inferSelect;
type Verification = NonNullable<AttemptRow["verification"]>;

/** ARCA's "number or date out of sequence": exactly what a re-send of an authorized number gets. */
export const ARCA_SEQUENCE_ERROR_CODE = 10016;

/**
 * `detail` prefix of a `not_sent` attempt that records a failure of OUR processing after the
 * document was saved (a hook, the database, a bug), reported as `processingFailed`.
 */
export const PROCESSING_FAILURE_DETAIL = "processing_failed";

const DETAIL_MAX_LENGTH = 2000;

function describeError(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return text.length > DETAIL_MAX_LENGTH ? `${text.slice(0, DETAIL_MAX_LENGTH)}...` : text;
}

function reasonOf(error: unknown): UnavailableReason | null {
  return error instanceof ArcaUnavailableError ? error.reason : null;
}

/** Records that nothing could be asked to ARCA this time (it stays `pending_cae`). */
async function recordNotSent(
  db: Db,
  doc: Pick<DocumentRow, "id" | "pointOfSale">,
  key: FiscalKey,
  error: ArcaUnavailableError | ArcaRequestError,
  ctx: FiscalContext,
): Promise<void> {
  const unavailable = error instanceof ArcaUnavailableError ? error : null;
  const requestError = error instanceof ArcaRequestError ? error : null;
  await db.insert(documentAuthorizationAttempts).values({
    documentId: doc.id,
    pointOfSale: key.pointOfSale,
    voucherType: voucherKeyOf(key).voucherType,
    ...authorizerColumns(ctx),
    outcome: "not_sent",
    unavailableReason: unavailable?.reason ?? null,
    detail: unavailable?.detail ?? null,
    errors: requestError?.errors ?? null,
    userId: ctx.actor.userId,
    resolvedAt: sql`now()`,
  });
}

/**
 * Records that processing failed after the document was saved: a `not_sent` attempt with the
 * error in `detail` (prefix `PROCESSING_FAILURE_DETAIL`) and no ARCA reason. The document stays
 * `pending_cae`; an attempt whose answer is unknown stays unknown and is verified before
 * anything else is sent for that sequence.
 */
export async function recordProcessingFailure(
  db: Db,
  documentId: number,
  key: FiscalKey,
  error: unknown,
  ctx: FiscalContext,
): Promise<void> {
  await db.insert(documentAuthorizationAttempts).values({
    documentId,
    pointOfSale: key.pointOfSale,
    voucherType: voucherKeyOf(key).voucherType,
    ...authorizerColumns(ctx),
    outcome: "not_sent",
    detail: `${PROCESSING_FAILURE_DETAIL}: ${describeError(error)}`,
    userId: ctx.actor.userId,
    resolvedAt: sql`now()`,
  });
}

/**
 * A second lookup of `attempt`'s number, as a new row (the attempt and its verification are
 * frozen by the trigger). Without `found` it is UNKNOWN: the next reconciliation queries it.
 */
async function insertRecheck(
  tx: Db,
  attempt: AttemptRow,
  why: string,
  ctx: FiscalContext,
  found?: { verification: Verification; cae?: string },
  reason: UnavailableReason | null = null,
): Promise<number> {
  const [row] = await tx
    .insert(documentAuthorizationAttempts)
    .values({
      documentId: attempt.documentId,
      pointOfSale: attempt.pointOfSale,
      voucherType: attempt.voucherType,
      number: attempt.number,
      issueDate: attempt.issueDate,
      request: attempt.request,
      ...authorizerColumns(ctx),
      outcome: "unavailable",
      verification: found?.verification ?? null,
      cae: found?.cae ?? null,
      unavailableReason: reason,
      detail: `recheck of attempt ${attempt.id}: ${why}`.slice(0, DETAIL_MAX_LENGTH),
      userId: ctx.actor.userId,
      resolvedAt: sql`now()`,
    })
    .returning({ id: documentAuthorizationAttempts.id });
  return row!.id;
}

/**
 * Runs `work`; if it throws, leaves an unknown re-check of `attempt` (so the next
 * reconciliation looks its number up again instead of sending the document anew) and rethrows.
 */
async function orRecheckLater<T>(
  db: Db,
  attempt: AttemptRow,
  why: string,
  ctx: FiscalContext,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    await db.transaction(async (tx) => {
      await insertRecheck(tx, attempt, `${why}: ${describeError(error)}`, ctx, undefined, reasonOf(error));
    });
    throw error;
  }
}

async function loadAttempt(db: Db, attemptId: number, forUpdate = false): Promise<AttemptRow> {
  const query = db.select().from(documentAuthorizationAttempts).where(eq(documentAuthorizationAttempts.id, attemptId));
  const [row] = forUpdate ? await query.for("update") : await query;
  if (row === undefined) throw new Error(`Authorization attempt ${attemptId} not found`);
  return row;
}

function isArcaQueryError(error: unknown): error is ArcaUnavailableError | ArcaRequestError {
  return error instanceof ArcaUnavailableError || error instanceof ArcaRequestError;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

// ---------------------------------------------------------------------------------------------
// Results.
// ---------------------------------------------------------------------------------------------

async function finalizeAuthorized(
  tx: Db,
  doc: DocumentRow,
  data: { number: number; date: string; cae: string; caeDueDate: string; attemptId: number; via: "answer" | "query" },
  ctx: FiscalContext,
): Promise<void> {
  await tx
    .update(documents)
    .set({
      status: "authorized",
      number: data.number,
      date: data.date,
      cae: data.cae,
      caeDueDate: data.caeDueDate,
    })
    .where(eq(documents.id, doc.id));

  // Every invoice is a debit in the current account; a credit note a credit (DECISIONES 8, 10).
  const amount = doc.type === "credit_note" ? toDecimal(doc.total).negated() : toDecimal(doc.total);
  if (!amount.isZero()) {
    await tx.insert(accountMovements).values({
      customerId: doc.customerId,
      amount: toMoneyString(amount),
      documentId: doc.id,
    });
  }

  await writeAudit(tx, ctx.actor, {
    entity: DOCUMENT_ENTITY,
    entityId: doc.id,
    action: "authorize",
    data: {
      number: data.number,
      date: data.date,
      cae: data.cae,
      caeDueDate: data.caeDueDate,
      attemptId: data.attemptId,
      via: data.via,
      accountMovement: toMoneyString(amount),
    },
  });

  await runAuthorizedHooks(
    tx,
    {
      id: doc.id,
      type: doc.type as FiscalType,
      letter: doc.letter as InvoiceLetter,
      pointOfSale: doc.pointOfSale,
      number: data.number,
      date: data.date,
      customerId: doc.customerId,
      total: doc.total,
      originId: doc.originId,
      paymentTerm: doc.paymentTerm,
      isStockpile: doc.isStockpile,
      returnsGoods: doc.returnsGoods,
    },
    ctx,
  );
}

/** Authorizes pending `doc` with OUR voucher as ARCA has it (`lookup`), inside `tx`. */
async function adoptVoucher(
  tx: Db,
  doc: DocumentRow,
  lookup: VoucherLookup,
  attemptId: number,
  ctx: FiscalContext,
): Promise<void> {
  await finalizeAuthorized(
    tx,
    doc,
    {
      number: lookup.number,
      date: lookup.issueDate,
      cae: lookup.cae,
      caeDueDate: lookup.caeDueDate,
      attemptId,
      via: "query",
    },
    ctx,
  );
}

/** ARCA rejected the request: the number was not used. Release it and void the document. */
async function voidRejected(
  tx: Db,
  doc: DocumentRow,
  attempt: { id: number; number: number | null },
  errors: ArcaMessage[],
  ctx: FiscalContext,
): Promise<void> {
  await tx.update(documents).set({ number: null }).where(eq(documents.id, doc.id));
  await markVoided(tx, doc.id, ctx.actor, {
    movements: INVOICES,
    extraAudit: { reason: "arca_rejected", attemptId: attempt.id, attemptedNumber: attempt.number, errors },
  });
}

// ---------------------------------------------------------------------------------------------
// Verification of unknown outcomes (contract (b)).
// ---------------------------------------------------------------------------------------------

const unknownOutcomes = ["sent", "unavailable"] as const;

/** Attempts of `key` whose answer is unknown and that nobody verified yet. */
async function unknownAttempts(db: Db, key: FiscalKey): Promise<AttemptRow[]> {
  const voucherKey = voucherKeyOf(key);
  return db
    .select()
    .from(documentAuthorizationAttempts)
    .where(
      and(
        eq(documentAuthorizationAttempts.pointOfSale, voucherKey.pointOfSale),
        eq(documentAuthorizationAttempts.voucherType, voucherKey.voucherType),
        inArray(documentAuthorizationAttempts.outcome, [...unknownOutcomes]),
        isNull(documentAuthorizationAttempts.verification),
        isNotNull(documentAuthorizationAttempts.number),
      ),
    )
    .orderBy(asc(documentAuthorizationAttempts.id));
}

export interface ReconcileResult {
  /** Attempts this pass marked `absent` (ARCA had nothing under their number). */
  absent: AttemptRow[];
  /**
   * Documents whose finalization failed in this pass (a hook threw...), with the error: still
   * `pending_cae`, their attempt still unknown, and a processing failure recorded on them.
   */
  failed: Map<number, unknown>;
}

/**
 * Asks ARCA about every attempt of the sequence whose answer is unknown (any document of the
 * sequence, not only the one being issued: a pending invoice holding number N must be resolved
 * before another one can take N). Ours -> the document is authorized with that CAE (no re-send);
 * someone else's or absent -> the number is released. Then any pending document of the sequence
 * still holding a number without an unknown attempt releases it (defensive).
 *
 * Each attempt is handled on its own: a failure while finalizing a document (its hooks) is
 * recorded on it, the document stays pending with its attempt unknown (the next pass adopts it
 * again), and the pass goes on (`failed`). Throws `ArcaUnavailableError` / `ArcaRequestError`
 * when ARCA cannot answer: nothing may be renumbered or re-sent then. Call it holding the lease
 * of `key`.
 */
export async function reconcileSequence(db: Db, key: FiscalKey, ctx: FiscalContext): Promise<ReconcileResult> {
  const voucherKey = voucherKeyOf(key);
  const lease = currentLease(key);
  const result: ReconcileResult = { absent: [], failed: new Map() };
  for (const attempt of await unknownAttempts(db, key)) {
    if (result.failed.has(attempt.documentId)) continue;
    const number = attempt.number!;
    await renewLease(db, lease);
    const lookup = await ctx.authorizer.queryVoucher({ ...voucherKey, number });
    const request = attempt.request as AuthorizationRequest;
    const ours = lookup !== null && isSameVoucher(lookup, request);
    const verification: Verification = ours ? "ours" : lookup === null ? "absent" : "other";

    try {
      const marked = await db.transaction(async (tx) => {
        const { document: doc } = await lockChain(tx, attempt.documentId);
        const current = await loadAttempt(tx, attempt.id, true);
        // Its sender wrote an answer meanwhile (and handled it), or another pass verified it.
        if (current.verification !== null || current.outcome === "authorized" || current.outcome === "rejected") {
          return false;
        }
        await tx
          .update(documentAuthorizationAttempts)
          .set({ verification, ...(ours ? { cae: lookup.cae } : {}), resolvedAt: sql`now()` })
          .where(eq(documentAuthorizationAttempts.id, attempt.id));
        if (doc.status !== "pending_cae") return true;
        if (ours) {
          await adoptVoucher(tx, doc, lookup, attempt.id, ctx);
        } else if (doc.number === number) {
          await tx.update(documents).set({ number: null }).where(eq(documents.id, doc.id));
        }
        return true;
      });
      if (marked && verification === "absent") result.absent.push(attempt);
    } catch (error) {
      result.failed.set(attempt.documentId, error);
      await recordProcessingFailure(db, attempt.documentId, key, error, ctx);
    }
  }

  // Invariant: a pending document holds a number only while an attempt with it is unknown.
  const stale = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.status, "pending_cae"),
        eq(documents.type, key.type),
        eq(documents.letter, key.letter),
        eq(documents.pointOfSale, key.pointOfSale),
        isNotNull(documents.number),
      ),
    );
  for (const row of stale) {
    if (result.failed.has(row.id)) continue;
    await db.transaction(async (tx) => {
      const { document: doc } = await lockChain(tx, row.id);
      if (doc.status !== "pending_cae" || doc.number === null) return;
      const [unknown] = await tx
        .select({ id: documentAuthorizationAttempts.id })
        .from(documentAuthorizationAttempts)
        .where(
          and(
            eq(documentAuthorizationAttempts.documentId, doc.id),
            eq(documentAuthorizationAttempts.number, doc.number),
            inArray(documentAuthorizationAttempts.outcome, [...unknownOutcomes]),
            isNull(documentAuthorizationAttempts.verification),
          ),
        )
        .limit(1);
      if (unknown !== undefined) return;
      await tx.update(documents).set({ number: null }).where(eq(documents.id, doc.id));
    });
  }
  return result;
}

/**
 * Second lookup of numbers this pass marked `absent` that `getLastAuthorizedNumber` now
 * covers: a request whose answer was lost may have landed between the first lookup and that
 * call. Ours -> adopted (re-check row `ours`). If a lookup cannot be made, every remaining one
 * is left as an unknown re-check row (so nothing of those documents is re-sent before it is
 * looked up) and the error is thrown.
 */
async function recheckCovered(
  db: Db,
  key: FiscalKey,
  covered: readonly AttemptRow[],
  ctx: FiscalContext,
  failed: Map<number, unknown>,
): Promise<void> {
  const voucherKey = voucherKeyOf(key);
  const lease = currentLease(key);
  const why = "number covered by the last authorized one after it was found absent";
  for (const [index, attempt] of covered.entries()) {
    let lookup: VoucherLookup | null;
    try {
      await renewLease(db, lease);
      lookup = await ctx.authorizer.queryVoucher({ ...voucherKey, number: attempt.number! });
    } catch (error) {
      await db.transaction(async (tx) => {
        for (const left of covered.slice(index)) {
          await insertRecheck(tx, left, `${why}; lookup failed: ${describeError(error)}`, ctx, undefined, reasonOf(error));
        }
      });
      throw error;
    }
    if (lookup === null || !isSameVoucher(lookup, attempt.request as AuthorizationRequest)) continue;
    const found = lookup;
    try {
      await orRecheckLater(db, attempt, `${why}; adoption failed`, ctx, () =>
        db.transaction(async (tx) => {
          const { document: doc } = await lockChain(tx, attempt.documentId);
          const recheckId = await insertRecheck(tx, attempt, why, ctx, { verification: "ours", cae: found.cae });
          if (doc.status === "pending_cae") await adoptVoucher(tx, doc, found, recheckId, ctx);
        }),
      );
    } catch (error) {
      failed.set(attempt.documentId, error);
      await recordProcessingFailure(db, attempt.documentId, key, error, ctx);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Sending.
// ---------------------------------------------------------------------------------------------

function normalizeResult(result: AuthorizationResult, number: number): AuthorizationResult {
  // An approval of another number cannot be trusted (the real client already maps it).
  if (result.status === "authorized" && result.number !== number) {
    return {
      status: "unavailable",
      reason: "invalid_response",
      detail: `authorized number ${result.number}, asked ${number}`,
    };
  }
  return result;
}

/**
 * Asks ARCA for the CAE of pending document `documentId`: reconciles the sequence first, then
 * last authorized + 1, dated today, persisted with its attempt BEFORE `authorize`, and the
 * answer written in a second transaction. Call it holding the lease of `key`
 * (`withSequenceLease`), outside any transaction. Never throws for ARCA outcomes: an
 * unreachable ARCA leaves it pending with a `not_sent` attempt. Throws when OUR processing
 * fails (a hook, the database, the lease lost before sending: `fiscal_sequence_busy`); the
 * document then stays `pending_cae` and nothing is re-sent before its attempts are verified.
 */
export async function authorizePending(
  db: Db,
  documentId: number,
  key: FiscalKey,
  ctx: FiscalContext,
): Promise<void> {
  const voucherKey = voucherKeyOf(key);
  const lease = currentLease(key);
  const isPending = async () => {
    const [current] = await db
      .select({ status: documents.status })
      .from(documents)
      .where(eq(documents.id, documentId));
    if (current === undefined) throw new DomainError("document_not_found");
    return current.status === "pending_cae";
  };
  // Another caller (a concurrent retry) may have finished it before we got the lease.
  if (!(await isPending())) return;
  let last: number;
  try {
    const pass = await reconcileSequence(db, key, ctx);
    // Its own lost answer was found but could not be adopted: never send it again.
    if (pass.failed.has(documentId)) throw asError(pass.failed.get(documentId));
    if (!(await isPending())) return; // its lost answer was adopted by the reconciliation
    await renewLease(db, lease);
    last = await ctx.authorizer.getLastAuthorizedNumber(voucherKey);
    const covered = pass.absent.filter((attempt) => attempt.number! <= last);
    if (covered.length > 0) {
      await recheckCovered(db, key, covered, ctx, pass.failed);
      if (pass.failed.has(documentId)) throw asError(pass.failed.get(documentId));
      if (!(await isPending())) return;
    }
  } catch (error) {
    if (!isArcaQueryError(error)) throw error;
    await recordNotSent(db, { id: documentId, pointOfSale: key.pointOfSale }, key, error, ctx);
    return;
  }

  const number = last + 1;
  const issueDate = businessDate(ctx.now());

  // (a) Persist number, date and the whole request before sending.
  const prepared = await db.transaction(async (tx) => {
    const { document: doc } = await lockChain(tx, documentId);
    if (doc.status !== "pending_cae") return null;
    const request = buildAuthorizationRequest({
      ...(await authorizationInputOf(tx, doc)),
      number,
      issueDate,
    });
    // Right before sending: we still hold the lease (its row stays locked until this commit)
    // and it is extended for one more call.
    await renewLease(tx, lease);
    const [earlier] = await tx
      .select({ id: documentAuthorizationAttempts.id })
      .from(documentAuthorizationAttempts)
      .where(
        and(
          eq(documentAuthorizationAttempts.pointOfSale, request.pointOfSale),
          eq(documentAuthorizationAttempts.voucherType, request.voucherType),
          eq(documentAuthorizationAttempts.number, number),
          ne(documentAuthorizationAttempts.outcome, "not_sent"),
        ),
      )
      .limit(1);
    await tx.update(documents).set({ number, date: issueDate }).where(eq(documents.id, doc.id));
    const [attempt] = await tx
      .insert(documentAuthorizationAttempts)
      .values({
        documentId: doc.id,
        pointOfSale: request.pointOfSale,
        voucherType: request.voucherType,
        number,
        issueDate,
        request,
        ...authorizerColumns(ctx),
        outcome: "sent",
        userId: ctx.actor.userId,
      })
      .returning({ id: documentAuthorizationAttempts.id });
    return { request, attemptId: attempt!.id, resend: earlier !== undefined };
  });
  if (prepared === null) return;

  // A throw here is a programmer error: the attempt stays `sent` (unknown) and the next retry
  // verifies it before anything else.
  const result = normalizeResult(await ctx.authorizer.authorize(prepared.request), number);

  const followUp = await db.transaction(async (tx): Promise<"adopt" | "confirm" | null> => {
    const { document: doc } = await lockChain(tx, documentId);
    const attempt = await loadAttempt(tx, prepared.attemptId, true);
    const holdingLease = await extendLease(tx, lease);
    // Someone else (a holder that took over an expired lease) verified this attempt while it
    // was in flight: its verdict was made without our answer, so do not apply ours blindly.
    const resolvedElsewhere = attempt.verification !== null || attempt.outcome !== "sent";
    if (attempt.outcome === "sent") {
      await tx
        .update(documentAuthorizationAttempts)
        .set({
          outcome: result.status,
          unavailableReason: result.status === "unavailable" ? result.reason : null,
          detail: result.status === "unavailable" ? (result.detail ?? null) : null,
          errors: result.status === "rejected" ? result.errors : null,
          observations: result.status === "unavailable" ? null : result.observations,
          cae: result.status === "authorized" ? result.cae : null,
          resolvedAt: sql`now()`,
        })
        .where(eq(documentAuthorizationAttempts.id, prepared.attemptId));
    }
    if (doc.status !== "pending_cae") return null; // already finalized by someone else
    if (resolvedElsewhere) {
      // The voucher exists: adopt it after a lookup (outside this transaction).
      if (result.status === "authorized") return "adopt";
      // Marked absent before our request landed: look it up again before any re-send.
      if (attempt.verification === "absent" && result.status === "unavailable") {
        await insertRecheck(tx, attempt, "answer arrived after the attempt was verified absent", ctx, undefined, result.reason);
      }
      return null;
    }
    if (result.status === "authorized") {
      await finalizeAuthorized(
        tx,
        doc,
        {
          number,
          date: issueDate,
          cae: result.cae,
          caeDueDate: result.caeDueDate,
          attemptId: prepared.attemptId,
          via: "answer",
        },
        ctx,
      );
      return null;
    }
    if (result.status === "rejected") {
      // (c) A rejection of a number sent before (or a sequence error) proves nothing about the
      // earlier send: confirm with a lookup first.
      if (prepared.resend || result.errors.some((error) => error.code === ARCA_SEQUENCE_ERROR_CODE)) {
        return "confirm";
      }
      // First send of this number, every earlier unknown attempt verified before it: the
      // number was not used. Without the lease we do not void (the next retry decides).
      if (holdingLease) await voidRejected(tx, doc, { id: prepared.attemptId, number }, result.errors, ctx);
    }
    // unavailable: stays pending_cae holding the number; the next retry queries it first.
    return null;
  });

  if (followUp === "adopt") await adoptAfterLateAnswer(db, prepared.attemptId, key, ctx);
  if (followUp === "confirm") await confirmRejectedResend(db, prepared.attemptId, key, ctx);
}

/**
 * ARCA authorized our request but its attempt had already been verified by someone else (who
 * may have marked it absent): adopt the voucher for this document after checking it with a
 * lookup, instead of leaving an "absent" mark that would make a later retry send it again.
 */
async function adoptAfterLateAnswer(db: Db, attemptId: number, key: FiscalKey, ctx: FiscalContext): Promise<void> {
  const attempt = await loadAttempt(db, attemptId);
  const request = attempt.request as AuthorizationRequest;
  const why = "authorized answer arrived after the attempt was verified";
  let lookup: VoucherLookup | null;
  try {
    lookup = await orRecheckLater(db, attempt, `${why}; lookup failed`, ctx, () =>
      ctx.authorizer.queryVoucher({ ...voucherKeyOf(key), number: attempt.number! }),
    );
  } catch (error) {
    if (isArcaQueryError(error)) return; // stays pending; the unknown re-check is verified later
    throw error;
  }
  await orRecheckLater(db, attempt, `${why}; adoption failed`, ctx, () =>
    db.transaction(async (tx) => {
      const { document: doc } = await lockChain(tx, attempt.documentId);
      if (doc.status !== "pending_cae") return;
      if (lookup !== null && isSameVoucher(lookup, request)) {
        const recheckId = await insertRecheck(tx, attempt, why, ctx, { verification: "ours", cae: lookup.cae });
        await adoptVoucher(tx, doc, lookup, recheckId, ctx);
      } else {
        await insertRecheck(tx, attempt, `${why}; not found by the lookup`, ctx);
      }
    }),
  );
}

/**
 * Contract (c): ARCA rejected a number that had been sent before (or answered 10016). Look it
 * up: ours -> adopt (the attempt is verified `ours`); absent -> void (only holding the lease);
 * someone else's -> release the number, stays pending (a retry renumbers); ARCA unreachable ->
 * stays `pending_cae` with an unknown re-check row.
 */
async function confirmRejectedResend(db: Db, attemptId: number, key: FiscalKey, ctx: FiscalContext): Promise<void> {
  const lease = currentLease(key);
  const attempt = await loadAttempt(db, attemptId);
  const number = attempt.number!;
  const why = "rejected re-send";
  let lookup: VoucherLookup | null;
  try {
    lookup = await orRecheckLater(db, attempt, `${why}; confirming lookup failed`, ctx, async () => {
      await extendLease(db, lease);
      return ctx.authorizer.queryVoucher({ ...voucherKeyOf(key), number });
    });
  } catch (error) {
    if (isArcaQueryError(error)) return;
    throw error;
  }
  const found = lookup;
  await orRecheckLater(db, attempt, `${why}; applying the lookup failed`, ctx, () =>
    db.transaction(async (tx) => {
      const { document: doc } = await lockChain(tx, attempt.documentId);
      if (doc.status !== "pending_cae") return;
      // Any request of this document under that number (the re-send may have been re-dated).
      const requests = await tx
        .select({ request: documentAuthorizationAttempts.request })
        .from(documentAuthorizationAttempts)
        .where(
          and(
            eq(documentAuthorizationAttempts.documentId, doc.id),
            eq(documentAuthorizationAttempts.number, number),
            isNotNull(documentAuthorizationAttempts.request),
          ),
        );
      const ours =
        found !== null && requests.some((row) => isSameVoucher(found, row.request as AuthorizationRequest))
          ? found
          : null;
      const verification: Verification = ours !== null ? "ours" : found === null ? "absent" : "other";
      await tx
        .update(documentAuthorizationAttempts)
        .set({ verification, ...(ours !== null ? { cae: ours.cae } : {}), resolvedAt: sql`now()` })
        .where(and(eq(documentAuthorizationAttempts.id, attempt.id), isNull(documentAuthorizationAttempts.verification)));
      if (ours !== null) {
        await adoptVoucher(tx, doc, ours, attempt.id, ctx);
        return;
      }
      if (found === null && (await extendLease(tx, lease))) {
        await voidRejected(tx, doc, { id: attempt.id, number }, (attempt.errors as ArcaMessage[] | null) ?? [], ctx);
        return;
      }
      if (doc.number === number) await tx.update(documents).set({ number: null }).where(eq(documents.id, doc.id));
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// What a caller gets back.
// ---------------------------------------------------------------------------------------------

/** A fiscal document after an issue or retry, with the answer of its last attempt. */
export interface FiscalDocumentResult {
  id: number;
  type: FiscalType;
  letter: InvoiceLetter;
  pointOfSale: number;
  /** `authorized` (has CAE), `pending_cae` (retry later) or `voided` (ARCA rejected it). */
  status: "pending_cae" | "authorized" | "voided";
  /** Null while pending without a number and after a rejection (the number was released). */
  number: number | null;
  date: string;
  cae: string | null;
  caeDueDate: string | null;
  customerId: number;
  total: string;
  originId: number | null;
  paymentTerm: PaymentTerm | null;
  isStockpile: boolean;
  returnsGoods: boolean;
  /** Errors of the last attempt (a rejection, or a query error while ARCA was unreachable). */
  errors: ArcaMessage[];
  /** Observations ARCA attached to the last answer. */
  observations: ArcaMessage[];
  /** Why the last attempt could not get an answer, when pending. */
  unavailableReason: UnavailableReason | null;
  /**
   * Pending because OUR processing failed after the document was saved (a hook, the database,
   * the sequence lease lost): retry THIS document (`retryPendingInvoice`), do not issue it
   * again. Text: `es.arca.processingFailed`.
   */
  processingFailed: boolean;
}

export async function fiscalDocumentResult(db: Db, documentId: number): Promise<FiscalDocumentResult> {
  const [doc] = await db.select().from(documents).where(eq(documents.id, documentId));
  if (doc === undefined) throw new DomainError("document_not_found");
  if ((doc.type !== "invoice" && doc.type !== "credit_note") || doc.letter === "X") {
    throw new DomainError("document_not_fiscal");
  }
  if (doc.status !== "pending_cae" && doc.status !== "authorized" && doc.status !== "voided") {
    throw new Error(`Fiscal document ${doc.id} is ${doc.status}`);
  }
  const [last] = await db
    .select()
    .from(documentAuthorizationAttempts)
    .where(eq(documentAuthorizationAttempts.documentId, documentId))
    .orderBy(desc(documentAuthorizationAttempts.id))
    .limit(1);
  return {
    id: doc.id,
    type: doc.type,
    letter: doc.letter,
    pointOfSale: doc.pointOfSale,
    status: doc.status,
    number: doc.number,
    date: doc.date,
    cae: doc.cae,
    caeDueDate: doc.caeDueDate,
    customerId: doc.customerId,
    total: doc.total,
    originId: doc.originId,
    paymentTerm: doc.paymentTerm,
    isStockpile: doc.isStockpile,
    returnsGoods: doc.returnsGoods,
    errors: (last?.errors as ArcaMessage[] | null) ?? [],
    observations: (last?.observations as ArcaMessage[] | null) ?? [],
    unavailableReason:
      doc.status === "pending_cae" ? ((last?.unavailableReason as UnavailableReason | null) ?? null) : null,
    processingFailed:
      doc.status === "pending_cae" &&
      last?.outcome === "not_sent" &&
      (last.detail?.startsWith(PROCESSING_FAILURE_DETAIL) ?? false),
  };
}

/**
 * Runs the authorization of a document that `save` creates (or moves to `pending_cae`) under
 * the sequence lease. Before `save` commits, any error is thrown (nothing was written). After
 * it, a failure of OUR processing does not throw: it is recorded on the saved document
 * (`processingFailed`) and its result is returned, so the user retries THAT document instead
 * of creating another one. `save` returns `{ id, reused: true }` for a document it did not
 * create now (idempotent request): it is returned as it is.
 */
export async function issueUnderLease(
  db: Db,
  key: FiscalKey,
  ctx: FiscalContext,
  save: () => Promise<{ id: number; reused: boolean }>,
): Promise<FiscalDocumentResult> {
  // Assigned inside the callback (`as` keeps TypeScript from narrowing it to null).
  let saved = null as number | null;
  try {
    await withSequenceLease(
      db,
      key,
      async () => {
        const { id, reused } = await save();
        saved = id;
        if (reused) return;
        try {
          await authorizePending(db, id, key, ctx);
        } catch (error) {
          await recordProcessingFailure(db, id, key, error, ctx);
        }
      },
      sequenceLeaseSecondsFor(ctx.authorizer),
    );
  } catch (error) {
    if (saved === null) throw error;
  }
  if (saved === null) throw new Error("issueUnderLease: nothing was saved");
  return fiscalDocumentResult(db, saved);
}

/** The sequence key of a stored fiscal document. Throws `document_not_fiscal`. */
export function fiscalKeyOf(doc: Pick<DocumentRow, "type" | "letter" | "pointOfSale">): FiscalKey {
  if ((doc.type !== "invoice" && doc.type !== "credit_note") || doc.letter === "X") {
    throw new DomainError("document_not_fiscal");
  }
  return { type: doc.type, letter: doc.letter, pointOfSale: doc.pointOfSale };
}

export function sameKey(a: FiscalKey, b: FiscalKey): boolean {
  return a.type === b.type && a.letter === b.letter && a.pointOfSale === b.pointOfSale;
}

/** Today's business date for this context. */
export function todayOf(ctx: FiscalContext): string {
  return businessDate(ctx.now());
}
