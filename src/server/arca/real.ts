import { assertArcaProductionAllowed as assertProductionAllowed } from "@/server/env";

import { findRequestIssues } from "./request";
import type { FetchLike } from "./soap";
import {
  ArcaRequestError,
  ArcaUnavailableError,
  type AuthorizationRequest,
  type AuthorizationResult,
  type InvoiceAuthorizer,
  type VoucherKey,
  type VoucherLookup,
} from "./types";
import { WSAA_URLS, WsaaTicketProvider } from "./wsaa";
import { WSFE_URLS, WsfeClient, type ServiceStatus, type WsfeAuth, type WsfeFailure } from "./wsfe";

export type ArcaEnvironment = "homologation" | "production";

export interface RealAuthorizerOptions {
  environment: ArcaEnvironment;
  /** Issuer CUIT, 11 digits. */
  cuit: string;
  /** Signs a TRA as CMS (see `signTra`); built from the certificate and key on the server. */
  sign: (tra: string) => string;
  timeoutMs: number;
  ticketCachePath?: string;
  fetch?: FetchLike;
  now?: () => Date;
  /** Overrides of the service URLs (tests). */
  urls?: { wsaa?: string; wsfe?: string };
}

type Outcome<T> = T | WsfeFailure;

function isFailure<T extends object>(value: Outcome<T>): value is WsfeFailure {
  return "kind" in value && (value.kind === "token_rejected" || value.kind === "unavailable");
}

/** `InvoiceAuthorizer` over ARCA's WSAA + WSFEv1. Off unless ARCA_MODE=real. */
export class RealInvoiceAuthorizer implements InvoiceAuthorizer {
  readonly mode = "real" as const;
  readonly environment: ArcaEnvironment;
  /**
   * `withTicket` makes up to two rounds of (WSAA login + WSFE call), each HTTP call bounded by
   * `timeoutMs`: at most 4 x timeoutMs per call of this authorizer.
   */
  readonly maxCallMs: number;
  private readonly tickets: WsaaTicketProvider;
  private readonly wsfe: WsfeClient;
  private readonly cuit: string;

  constructor(options: RealAuthorizerOptions) {
    // Checked here too, not only in getArcaEnv: a hand-built env or a direct `new` must not
    // reach production by accident.
    assertProductionAllowed(options.environment);
    this.environment = options.environment;
    this.cuit = options.cuit;
    this.maxCallMs = 4 * options.timeoutMs;
    this.tickets = new WsaaTicketProvider({
      url: options.urls?.wsaa ?? WSAA_URLS[options.environment],
      service: "wsfe",
      sign: options.sign,
      timeoutMs: options.timeoutMs,
      fetch: options.fetch,
      now: options.now,
      cachePath: options.ticketCachePath,
      cacheKey: `${options.environment}:${options.cuit}:wsfe`,
    });
    this.wsfe = new WsfeClient({
      url: options.urls?.wsfe ?? WSFE_URLS[options.environment],
      timeoutMs: options.timeoutMs,
      fetch: options.fetch,
    });
  }

  /**
   * Runs a WSFE call with a valid ticket. When WSFE rejects the token (expired early,
   * revoked) the ticket is renewed once and the call repeated: a rejected token means the
   * request was not processed, so repeating it cannot authorize twice.
   */
  private async withTicket<T extends object>(
    call: (auth: WsfeAuth) => Promise<Outcome<T>>,
  ): Promise<T | Extract<WsfeFailure, { kind: "unavailable" }>> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const ticket = await this.tickets.getTicket();
      if (!ticket.ok) return { kind: "unavailable", reason: ticket.reason, detail: ticket.detail };
      const { token, sign } = ticket.ticket;
      const outcome = await call({ token, sign, cuit: this.cuit });
      if (!isFailure(outcome)) return outcome;
      if (outcome.kind === "unavailable") return outcome;
      // Only the ticket this call used: a concurrent call may already hold a fresh one.
      await this.tickets.invalidate(token);
    }
    return { kind: "unavailable", reason: "wsfe_fault", detail: "Token rejected after renewing it" };
  }

  async getLastAuthorizedNumber(key: VoucherKey): Promise<number> {
    const outcome = await this.withTicket((auth) => this.wsfe.lastAuthorized(auth, key));
    if (outcome.kind === "unavailable") throw new ArcaUnavailableError(outcome.reason, outcome.detail);
    if (outcome.kind === "errors") throw new ArcaRequestError(outcome.errors);
    return outcome.number;
  }

  async queryVoucher(key: VoucherKey & { number: number }): Promise<VoucherLookup | null> {
    const outcome = await this.withTicket((auth) => this.wsfe.queryVoucher(auth, key));
    if (outcome.kind === "unavailable") throw new ArcaUnavailableError(outcome.reason, outcome.detail);
    if (outcome.kind === "errors") throw new ArcaRequestError(outcome.errors);
    return outcome.voucher;
  }

  async authorize(request: AuthorizationRequest): Promise<AuthorizationResult> {
    // Malformed values are programmer errors; ARCA-level issues are left for ARCA to judge.
    findRequestIssues(request);
    const outcome = await this.withTicket(
      async (auth) => (await this.wsfe.requestCae(auth, request)) as Outcome<AuthorizationResult>,
    );
    if ("kind" in outcome) {
      return { status: "unavailable", reason: outcome.reason, detail: outcome.detail };
    }
    return outcome;
  }

  /** FEDummy: whether WSFE, its database and its authentication server are up. */
  async health(): Promise<ServiceStatus | ArcaUnavailableError> {
    const outcome = await this.wsfe.dummy();
    if ("kind" in outcome) return new ArcaUnavailableError(
      outcome.kind === "unavailable" ? outcome.reason : "wsfe_fault",
      outcome.detail,
    );
    return outcome;
  }
}
