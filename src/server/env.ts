/** Reads the Postgres connection string, failing loudly when it is missing. */
export function getDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "DATABASE_URL is not set. Copy .env.example to .env and start Postgres with `docker compose up -d`.",
    );
  }
  return url;
}

const LOCAL_DATABASE_HOSTS = ["localhost", "127.0.0.1"];

/**
 * True when the connection string points at this machine. Destructive scripts (`db:reset`)
 * only run against a local database. An unparseable URL is not local.
 */
export function isLocalDatabaseUrl(url: string): boolean {
  try {
    return LOCAL_DATABASE_HOSTS.includes(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

const MIN_SESSION_SECRET_LENGTH = 32;

/** The value shipped in .env.example: public, so it must never sign production cookies. */
export const EXAMPLE_SESSION_SECRET = "dev-only-session-secret-change-me-0123456789";

/**
 * Reads the secret that signs the session cookie, failing loudly when it is missing, too
 * short, or (with NODE_ENV=production) still the public value of .env.example.
 */
export function getSessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < MIN_SESSION_SECRET_LENGTH) {
    throw new Error(
      `SESSION_SECRET is not set or is shorter than ${MIN_SESSION_SECRET_LENGTH} characters. Copy it from .env.example to .env (use a random value outside development).`,
    );
  }
  if (process.env.NODE_ENV === "production" && secret === EXAMPLE_SESSION_SECRET) {
    throw new Error(
      "SESSION_SECRET is the public value from .env.example. Generate a random one for production (openssl rand -base64 48).",
    );
  }
  return secret;
}

/**
 * The login page lists the seed users and their password only when `SHOW_DEMO_USERS=true`.
 * Off by default: a deployment that forgets the variable does not leak them.
 */
export function showDemoUsers(): boolean {
  return process.env.SHOW_DEMO_USERS === "true";
}

// ---------------------------------------------------------------------------
// ARCA (electronic invoicing). Read only on the server; see docs/ARCA.md.
// ---------------------------------------------------------------------------

export type ArcaMode = "mock" | "real";
export type ArcaEnvironmentName = "homologation" | "production";

export interface ArcaEnv {
  /** `ARCA_MODE`: mock (default) or real. */
  mode: ArcaMode;
  /** `ARCA_ENV`: homologation (default) or production. */
  environment: ArcaEnvironmentName;
  /** `ARCA_CUIT`: issuer CUIT, digits only. Required in real mode. */
  cuit: string | null;
  /** `ARCA_CERT_PATH` / `ARCA_KEY_PATH`: PEM files on the server. Required in real mode. */
  certPath: string | null;
  keyPath: string | null;
  /** `ARCA_KEY_PASSPHRASE`: only if the private key is encrypted. */
  keyPassphrase: string | null;
  /** `ARCA_TA_CACHE_PATH`: file where the WSAA ticket survives restarts (recommended). */
  ticketCachePath: string | null;
  /** `ARCA_TIMEOUT_MS`: per call to WSAA/WSFE. Default 20000. */
  timeoutMs: number;
  /** `ARCA_MOCK_FAIL`: failure injection of the mock (unavailable, rejected, flaky:<n>...). */
  mockFailure: string | null;
}

export const DEFAULT_ARCA_TIMEOUT_MS = 20_000;

function optionalEnv(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

/**
 * Reads and validates the ARCA_* variables, failing loudly on a wrong value. In real mode it
 * also requires CUIT, certificate and key paths, and production needs the explicit
 * `ARCA_ALLOW_PRODUCTION=true` on top of `ARCA_ENV=production`.
 */
export function getArcaEnv(): ArcaEnv {
  const mode = optionalEnv("ARCA_MODE") ?? "mock";
  if (mode !== "mock" && mode !== "real") {
    throw new Error(`ARCA_MODE="${mode}" is not valid. Use "mock" (default) or "real".`);
  }
  const environment = optionalEnv("ARCA_ENV") ?? "homologation";
  if (environment !== "homologation" && environment !== "production") {
    throw new Error(
      `ARCA_ENV="${environment}" is not valid. Use "homologation" (default) or "production".`,
    );
  }
  const timeoutText = optionalEnv("ARCA_TIMEOUT_MS");
  const timeoutMs = timeoutText === null ? DEFAULT_ARCA_TIMEOUT_MS : Number(timeoutText);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120_000) {
    throw new Error(`ARCA_TIMEOUT_MS="${timeoutText}" must be an integer between 1000 and 120000.`);
  }
  const cuitText = optionalEnv("ARCA_CUIT");
  const env: ArcaEnv = {
    mode,
    environment,
    cuit: cuitText === null ? null : cuitText.replace(/[-\s.]/g, ""),
    certPath: optionalEnv("ARCA_CERT_PATH"),
    keyPath: optionalEnv("ARCA_KEY_PATH"),
    keyPassphrase: process.env.ARCA_KEY_PASSPHRASE ? process.env.ARCA_KEY_PASSPHRASE : null,
    ticketCachePath: optionalEnv("ARCA_TA_CACHE_PATH"),
    timeoutMs,
    mockFailure: optionalEnv("ARCA_MOCK_FAIL"),
  };
  if (mode === "real") {
    const missing = [
      env.cuit === null && "ARCA_CUIT",
      env.certPath === null && "ARCA_CERT_PATH",
      env.keyPath === null && "ARCA_KEY_PATH",
    ].filter(Boolean);
    if (missing.length > 0) {
      throw new Error(`ARCA_MODE=real needs ${missing.join(", ")}. See docs/ARCA.md.`);
    }
    if (!/^\d{11}$/.test(env.cuit ?? "")) {
      throw new Error(`ARCA_CUIT="${cuitText}" must be the 11-digit CUIT of the company.`);
    }
    assertArcaProductionAllowed(environment);
  }
  return env;
}

/**
 * Throws unless production is explicitly allowed with `ARCA_ALLOW_PRODUCTION=true`. Read from
 * the process environment on every call (not from an `ArcaEnv` object), so an env built by
 * hand cannot skip it. Used by `getArcaEnv`, `createInvoiceAuthorizer` and the real
 * authorizer's constructor.
 */
export function assertArcaProductionAllowed(environment: ArcaEnvironmentName): void {
  if (environment === "production" && process.env.ARCA_ALLOW_PRODUCTION !== "true") {
    throw new Error(
      "ARCA_ENV=production also needs ARCA_ALLOW_PRODUCTION=true: production invoices are real and cannot be deleted.",
    );
  }
}

/**
 * The session cookie is `Secure` in production. `SESSION_COOKIE_SECURE=false` turns that off
 * to demo a production build over plain http on the local network.
 */
export function isSessionCookieSecure(): boolean {
  return process.env.NODE_ENV === "production" && process.env.SESSION_COOKIE_SECURE !== "false";
}

/**
 * `APP_BASE_URL`: public address of the app ("https://corralon.example.com"), used to put the
 * link to a document's PDF in WhatsApp messages (T15). Null when unset or not an http(s) URL:
 * the message then goes without the link. Returns origin + path only: query, hash and
 * trailing slashes are dropped ("https://x.com/app/?a=1#b" -> "https://x.com/app").
 */
export function getAppBaseUrl(): string | null {
  const value = process.env.APP_BASE_URL?.trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}
