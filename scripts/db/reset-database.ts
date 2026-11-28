import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";

import { runMigrations } from "../../src/server/db/migrate";
import { getDatabaseUrl, isLocalDatabaseUrl } from "../../src/server/env";

/**
 * Returns DATABASE_URL after checking that a destructive command may run against it:
 * never with NODE_ENV=production and only when the host is this machine.
 * Shared by `pnpm db:reset` and `pnpm db:seed` (which resets before loading).
 */
export function getResettableDatabaseUrl(command: string): string {
  if (process.env.NODE_ENV === "production") {
    throw new Error(`${command} drops every table and refuses to run with NODE_ENV=production.`);
  }

  const databaseUrl = getDatabaseUrl();
  if (!isLocalDatabaseUrl(databaseUrl)) {
    throw new Error(
      `${command} drops every table and only runs when the DATABASE_URL host is localhost or 127.0.0.1.`,
    );
  }
  return databaseUrl;
}

/**
 * Wipes the database (schemas `public` and `drizzle`) and re-applies every migration.
 * The pool must come from `getResettableDatabaseUrl`.
 */
export async function wipeAndMigrate(pool: Pool): Promise<void> {
  // `drizzle` holds the migrations journal table; dropping it makes the migrator start over.
  await pool.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
  await pool.query("DROP SCHEMA IF EXISTS public CASCADE");
  await pool.query("CREATE SCHEMA public");
  console.log("Database wiped.");

  await runMigrations(drizzle(pool));
  console.log("Migrations applied.");
}
