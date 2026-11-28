import "dotenv/config";

import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import { runMigrations } from "../../src/server/db/migrate";
import { getDatabaseUrl } from "../../src/server/env";

async function main() {
  const pool = new Pool({ connectionString: getDatabaseUrl() });
  try {
    await runMigrations(drizzle(pool));
    console.log("Migrations applied.");
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error("Migration failed:", error);
  process.exit(1);
});
