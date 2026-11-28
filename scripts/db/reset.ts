// Wipes the database (schemas `public` and `drizzle`) and re-applies every migration.
// It does not seed: run `pnpm db:seed` afterwards.
import "dotenv/config";

import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import { runMigrations } from "../../src/server/db/migrate";
import { getDatabaseUrl, isLocalDatabaseUrl } from "../../src/server/env";

async function main() {
  if (process.env.NODE_ENV === "production") {
    throw new Error("db:reset drops every table and refuses to run with NODE_ENV=production.");
  }

  const databaseUrl = getDatabaseUrl();
  if (!isLocalDatabaseUrl(databaseUrl)) {
    throw new Error(
      "db:reset drops every table and only runs when the DATABASE_URL host is localhost or 127.0.0.1.",
    );
  }

  const pool = new Pool({ connectionString: databaseUrl });
  try {
    // `drizzle` holds the migrations journal table; dropping it makes the migrator start over.
    await pool.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
    await pool.query("DROP SCHEMA IF EXISTS public CASCADE");
    await pool.query("CREATE SCHEMA public");
    console.log("Database wiped.");

    await runMigrations(drizzle(pool));
    console.log("Migrations applied.");
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error("Reset failed:", error);
  process.exit(1);
});
