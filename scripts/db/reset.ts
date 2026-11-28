// Wipes the database (schemas `public` and `drizzle`) and re-applies every migration.
// It does not seed: run `pnpm db:seed` afterwards (which also resets first).
import "dotenv/config";

import { Pool } from "pg";

import { getResettableDatabaseUrl, wipeAndMigrate } from "./reset-database";

async function main() {
  const pool = new Pool({ connectionString: getResettableDatabaseUrl("db:reset") });
  try {
    await wipeAndMigrate(pool);
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error("Reset failed:", error);
  process.exit(1);
});
