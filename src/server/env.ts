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

/**
 * The session cookie is `Secure` in production. `SESSION_COOKIE_SECURE=false` turns that off
 * to demo a production build over plain http on the local network.
 */
export function isSessionCookieSecure(): boolean {
  return process.env.NODE_ENV === "production" && process.env.SESSION_COOKIE_SECURE !== "false";
}
