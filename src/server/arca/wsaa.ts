import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import forge from "node-forge";

import { escapeXml, parseXml, pick, postSoap, soapEnvelope, textOf, type FetchLike } from "./soap";
import type { UnavailableReason } from "./types";

/**
 * WSAA (Web Service de Autenticación y Autorización): exchanges a signed "ticket request"
 * (TRA) for a "ticket de acceso" (TA: token + sign) valid ~12 h for one service ("wsfe").
 * Spec: ARCA, "Especificación técnica del WSAA".
 */

export const WSAA_URLS = {
  homologation: "https://wsaahomo.afip.gov.ar/ws/services/LoginCms",
  production: "https://wsaa.afip.gov.ar/ws/services/LoginCms",
} as const;

const WSAA_NAMESPACE = "http://wsaa.view.sua.dvadac.desein.afip.gov";

/** Argentina has no DST: its offset is always -03:00. */
const ARGENTINA_OFFSET_MINUTES = -180;

/** "2026-11-29T09:00:00-03:00" for that instant. */
export function formatArgentinaDateTime(date: Date): string {
  const shifted = new Date(date.getTime() + ARGENTINA_OFFSET_MINUTES * 60_000);
  return `${shifted.toISOString().slice(0, 19)}-03:00`;
}

export interface TraOptions {
  service: string;
  now: Date;
  /** 32-bit id of the request; defaults to the unix time in seconds. */
  uniqueId?: number;
}

/**
 * The TRA (loginTicketRequest). The validity window starts 10 minutes in the past so a
 * server clock a little ahead of ARCA's is not rejected (`xml.generationTime.invalid`).
 */
export function buildTra({ service, now, uniqueId }: TraOptions): string {
  const id = uniqueId ?? Math.floor(now.getTime() / 1000) % 2 ** 32;
  const generation = formatArgentinaDateTime(new Date(now.getTime() - 10 * 60_000));
  const expiration = formatArgentinaDateTime(new Date(now.getTime() + 10 * 60_000));
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<loginTicketRequest version="1.0">` +
    `<header><uniqueId>${id}</uniqueId>` +
    `<generationTime>${generation}</generationTime>` +
    `<expirationTime>${expiration}</expirationTime></header>` +
    `<service>${escapeXml(service)}</service>` +
    `</loginTicketRequest>`
  );
}

export interface SigningCredentials {
  /** X.509 certificate issued by ARCA, PEM. */
  certificatePem: string;
  /** Unencrypted private key, PEM (PKCS#1 or PKCS#8). */
  privateKeyPem: string;
}

/**
 * Signs the TRA as CMS SignedData (PKCS#7) with SHA-256, content included (not detached),
 * signer certificate embedded, base64 DER: what `openssl cms -sign -nodetach -outform der`
 * produces and WSAA expects in `loginCms.in0`.
 */
export function signTra(tra: string, credentials: SigningCredentials): string {
  const certificate = forge.pki.certificateFromPem(credentials.certificatePem);
  const key = forge.pki.privateKeyFromPem(credentials.privateKeyPem);
  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(tra, "utf8");
  p7.addCertificate(certificate);
  p7.addSigner({
    key,
    certificate,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      { type: forge.pki.oids.signingTime },
    ],
  });
  p7.sign({ detached: false });
  return forge.util.encode64(forge.asn1.toDer(p7.toAsn1()).getBytes());
}

export function buildLoginCmsEnvelope(cmsBase64: string): string {
  return soapEnvelope(`<wsaa:loginCms><wsaa:in0>${escapeXml(cmsBase64)}</wsaa:in0></wsaa:loginCms>`, {
    wsaa: WSAA_NAMESPACE,
  });
}

export interface AccessTicket {
  token: string;
  sign: string;
  generatedAt: Date;
  expiresAt: Date;
}

/** Parses the loginTicketResponse XML (the content of `loginCmsReturn`). */
export function parseLoginTicketResponse(xml: string): AccessTicket {
  const root = pick(parseXml(xml), "loginTicketResponse");
  const token = textOf(root, "credentials", "token");
  const sign = textOf(root, "credentials", "sign");
  const generation = Date.parse(textOf(root, "header", "generationTime") ?? "");
  const expiration = Date.parse(textOf(root, "header", "expirationTime") ?? "");
  if (!token || !sign || Number.isNaN(expiration)) {
    throw new Error("loginTicketResponse without token, sign or expirationTime");
  }
  return {
    token,
    sign,
    generatedAt: new Date(Number.isNaN(generation) ? expiration - 12 * 3_600_000 : generation),
    expiresAt: new Date(expiration),
  };
}

export type TicketResult =
  | { ok: true; ticket: AccessTicket }
  | { ok: false; reason: UnavailableReason; detail: string };

/** WSAA fault codes (without namespace prefix) we treat specially. */
export const WSAA_ALREADY_AUTHENTICATED = "coe.alreadyAuthenticated";

export interface LoginCmsCall {
  url: string;
  cmsBase64: string;
  timeoutMs: number;
  fetch?: FetchLike;
}

export async function loginCms(call: LoginCmsCall): Promise<TicketResult> {
  const response = await postSoap({
    url: call.url,
    soapAction: "",
    envelope: buildLoginCmsEnvelope(call.cmsBase64),
    timeoutMs: call.timeoutMs,
    fetch: call.fetch,
  });
  if (response.kind === "unavailable") {
    return { ok: false, reason: response.reason, detail: response.detail };
  }
  if (response.kind === "fault") {
    return {
      ok: false,
      reason: response.code === WSAA_ALREADY_AUTHENTICATED ? "wsaa_already_authenticated" : "wsaa_fault",
      detail: `${response.code}: ${response.message}`,
    };
  }
  const ticketXml = textOf(response.body, "loginCmsResponse", "loginCmsReturn");
  if (!ticketXml) {
    return { ok: false, reason: "invalid_response", detail: "loginCmsResponse without loginCmsReturn" };
  }
  try {
    return { ok: true, ticket: parseLoginTicketResponse(ticketXml) };
  } catch (error) {
    return {
      ok: false,
      reason: "invalid_response",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

export interface TicketProviderOptions {
  url: string;
  service: string;
  /** Signs a TRA (`signTra` with the loaded credentials). */
  sign: (tra: string) => string;
  timeoutMs: number;
  fetch?: FetchLike;
  now?: () => Date;
  /**
   * Optional JSON file where the ticket is kept across restarts. WSAA refuses a new ticket
   * while one is still valid for the same certificate and service (`coe.alreadyAuthenticated`),
   * so a restart without this file can leave invoicing unavailable for up to 12 h.
   */
  cachePath?: string;
  /** Key inside the cache file (environment + CUIT + service). */
  cacheKey: string;
  /** Renew this long before expiry. Default 10 minutes. */
  renewMarginMs?: number;
}

interface CachedTicketJson {
  token: string;
  sign: string;
  generatedAt: string;
  expiresAt: string;
}

/**
 * Hands out a valid access ticket: from memory, then from the cache file, then from WSAA.
 * Only one login is in flight at a time; concurrent callers share it.
 */
export class WsaaTicketProvider {
  private ticket: AccessTicket | null = null;
  private inFlight: Promise<TicketResult> | null = null;
  private cacheQueue: Promise<unknown> = Promise.resolve();
  private readonly now: () => Date;
  private readonly renewMarginMs: number;

  constructor(private readonly options: TicketProviderOptions) {
    this.now = options.now ?? (() => new Date());
    this.renewMarginMs = options.renewMarginMs ?? 10 * 60_000;
  }

  private isUsable(ticket: AccessTicket | null): ticket is AccessTicket {
    return ticket !== null && ticket.expiresAt.getTime() - this.renewMarginMs > this.now().getTime();
  }

  async getTicket(): Promise<TicketResult> {
    if (this.isUsable(this.ticket)) return { ok: true, ticket: this.ticket };
    this.inFlight ??= this.obtain().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  /**
   * WSFE rejected `rejectedToken`: forget it, in memory and in the cache file, but ONLY where
   * the stored ticket is still that one. Two calls that both failed with the same old ticket
   * must not discard the fresh ticket the first one already obtained: WSAA would refuse a
   * new login while that fresh ticket is valid (`coe.alreadyAuthenticated`) and, with the
   * fresh ticket gone from memory and file, invoicing would stop for up to 12 h.
   */
  async invalidate(rejectedToken: string): Promise<void> {
    if (this.ticket?.token === rejectedToken) this.ticket = null;
    await this.withCacheLock(async () => {
      const cached = await this.readCacheFile();
      if (cached?.[this.options.cacheKey]?.token !== rejectedToken) return;
      await this.writeCacheFile(cached, null);
    });
  }

  private async obtain(): Promise<TicketResult> {
    const cached = await this.readCache();
    if (this.isUsable(cached)) {
      this.ticket = cached;
      return { ok: true, ticket: cached };
    }
    let cmsBase64: string;
    try {
      cmsBase64 = this.options.sign(buildTra({ service: this.options.service, now: this.now() }));
    } catch (error) {
      return {
        ok: false,
        reason: "wsaa_fault",
        detail: `Could not sign the TRA: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    const result = await loginCms({
      url: this.options.url,
      cmsBase64,
      timeoutMs: this.options.timeoutMs,
      fetch: this.options.fetch,
    });
    if (result.ok) {
      this.ticket = result.ticket;
      await this.writeCache(result.ticket);
      return result;
    }
    if (result.reason === "wsaa_already_authenticated") {
      // Another process (or a previous run) may have stored the valid ticket meanwhile.
      const again = await this.readCache();
      if (this.isUsable(again)) {
        this.ticket = again;
        return { ok: true, ticket: again };
      }
    }
    return result;
  }

  /** Serializes read-modify-write of the cache file inside this process. */
  private withCacheLock<T>(work: () => Promise<T>): Promise<T> {
    const next = this.cacheQueue.then(work, work);
    this.cacheQueue = next.catch(() => undefined);
    return next;
  }

  /** The whole cache file (null when missing or unreadable); tightens its mode to 0600. */
  private async readCacheFile(): Promise<Record<string, CachedTicketJson> | null> {
    const { cachePath } = this.options;
    if (!cachePath) return null;
    let text: string;
    try {
      text = await readFile(cachePath, "utf8");
    } catch {
      return null;
    }
    await restrictMode(cachePath, PRIVATE_FILE_MODE);
    try {
      const parsed: unknown = JSON.parse(text);
      return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, CachedTicketJson>) : null;
    } catch {
      return null;
    }
  }

  private async readCache(): Promise<AccessTicket | null> {
    const entry = (await this.withCacheLock(() => this.readCacheFile()))?.[this.options.cacheKey];
    if (!entry?.token || !entry.sign) return null;
    return {
      token: entry.token,
      sign: entry.sign,
      generatedAt: new Date(entry.generatedAt),
      expiresAt: new Date(entry.expiresAt),
    };
  }

  private writeCache(ticket: AccessTicket): Promise<void> {
    return this.withCacheLock(async () => this.writeCacheFile(await this.readCacheFile(), ticket));
  }

  /** Call inside `withCacheLock`. */
  private async writeCacheFile(
    current: Record<string, CachedTicketJson> | null,
    ticket: AccessTicket | null,
  ): Promise<void> {
    const { cachePath, cacheKey } = this.options;
    if (!cachePath) return;
    const all = { ...current };
    if (ticket === null) {
      delete all[cacheKey];
    } else {
      all[cacheKey] = {
        token: ticket.token,
        sign: ticket.sign,
        generatedAt: ticket.generatedAt.toISOString(),
        expiresAt: ticket.expiresAt.toISOString(),
      };
    }
    // Unpredictable name, created exclusively: nobody can plant a file or link there first.
    const temporary = `${cachePath}.${randomBytes(12).toString("hex")}.tmp`;
    try {
      await mkdir(dirname(cachePath), { recursive: true, mode: PRIVATE_DIR_MODE });
      await writeFile(temporary, JSON.stringify(all, null, 2), {
        encoding: "utf8",
        mode: PRIVATE_FILE_MODE,
        flag: "wx",
      });
      await rename(temporary, cachePath);
      await restrictMode(cachePath, PRIVATE_FILE_MODE);
    } catch {
      // The cache is an optimization; failing to write it must not fail the invoice.
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }
}

/** Owner read/write only. On Windows `chmod` cannot express this and does nothing useful. */
const PRIVATE_FILE_MODE = 0o600;
/** Owner only, for a cache directory we create (existing directories are left alone). */
const PRIVATE_DIR_MODE = 0o700;

async function restrictMode(path: string, mode: number): Promise<void> {
  try {
    const current = (await stat(path)).mode & 0o777;
    if (current !== mode) await chmod(path, mode);
  } catch {
    // Best effort, like the rest of the cache.
  }
}
