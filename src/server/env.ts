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
