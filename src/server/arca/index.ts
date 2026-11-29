import "server-only";

import { isValidCuit } from "@/domain/tax-id";
import { assertArcaProductionAllowed, getArcaEnv, type ArcaEnv } from "@/server/env";

import { loadCredentials } from "./credentials";
import { createMockAuthorizer, parseMockFailure, type MockAuthorizerStore } from "./mock";
import { RealInvoiceAuthorizer } from "./real";
import type { FetchLike } from "./soap";
import type { InvoiceAuthorizer } from "./types";
import { signTra } from "./wsaa";

/**
 * Entry point of the ARCA module for the app. Importing this file from a client component
 * breaks the build (`server-only`). Pure pieces (types, request builder, QR, mock) can be
 * imported from their own files, e.g. by tests and the seed.
 */

export * from "./types";
export { buildAuthorizationRequest, type AuthorizationDocumentInput, type AssociatedDocumentInput } from "./request";
export { buildArcaQrUrl, type ArcaQrInput } from "./qr";
export { arcaVoucherType, arcaDocType, arcaReceptorVatCondition, voucherTypeInfo } from "./codes";
export { isSameVoucher } from "./match";
export {
  createInMemoryMockStore,
  createMockAuthorizer,
  MockInvoiceAuthorizer,
  type InMemoryMockStore,
  type MockAuthorizerStore,
  type MockFailure,
  type MockReservation,
  type MockSequenceState,
} from "./mock";
export { RealInvoiceAuthorizer } from "./real";

export interface CreateAuthorizerOptions {
  /**
   * ARCA-side state of the mock (sequences and authorized vouchers). Default: in memory, lost
   * on restart. T11: a DB-backed `MockAuthorizerStore` on its own table.
   */
  mockStore?: MockAuthorizerStore;
  /** Tests only. */
  fetch?: FetchLike;
}

/**
 * Builds the authorizer `env` asks for. In real mode it validates the whole configuration
 * up front (CUIT, readable certificate and key that match and have not expired, production
 * guard) and throws with a clear message instead of failing on the first invoice.
 */
export function createInvoiceAuthorizer(
  env: ArcaEnv,
  options: CreateAuthorizerOptions = {},
): InvoiceAuthorizer {
  if (env.mode === "mock") {
    return createMockAuthorizer({
      store: options.mockStore,
      failure: parseMockFailure(env.mockFailure ?? undefined),
    });
  }
  assertArcaProductionAllowed(env.environment);
  if (env.cuit === null || !isValidCuit(env.cuit)) {
    throw new Error(`ARCA_CUIT="${env.cuit ?? ""}" is not a valid CUIT.`);
  }
  if (env.certPath === null || env.keyPath === null) {
    throw new Error("ARCA_MODE=real needs ARCA_CERT_PATH and ARCA_KEY_PATH. See docs/ARCA.md.");
  }
  const credentials = loadCredentials({
    certPath: env.certPath,
    keyPath: env.keyPath,
    passphrase: env.keyPassphrase,
  });
  return new RealInvoiceAuthorizer({
    environment: env.environment,
    cuit: env.cuit,
    sign: (tra) => signTra(tra, credentials),
    timeoutMs: env.timeoutMs,
    ticketCachePath: env.ticketCachePath ?? undefined,
    fetch: options.fetch,
  });
}

const globalForArca = globalThis as unknown as { corralonInvoiceAuthorizer?: InvoiceAuthorizer };

/**
 * The process-wide authorizer chosen by `ARCA_MODE` (mock by default). Created on the first
 * call (options only matter then) and reused, so the WSAA ticket cache and the mock's
 * failure counters are shared by every request.
 */
export function getInvoiceAuthorizer(options: CreateAuthorizerOptions = {}): InvoiceAuthorizer {
  globalForArca.corralonInvoiceAuthorizer ??= createInvoiceAuthorizer(getArcaEnv(), options);
  return globalForArca.corralonInvoiceAuthorizer;
}

/** Tests only: forget the process-wide authorizer. */
export function resetInvoiceAuthorizerForTests(): void {
  delete globalForArca.corralonInvoiceAuthorizer;
}
