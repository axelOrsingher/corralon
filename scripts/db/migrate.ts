import "dotenv/config";

import path from "node:path";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

import { getDatabaseUrl } from "../../src/server/env";

async function main() {
  const pool = new Pool({ connectionString: getDatabaseUrl() });
  try {
    await migrate(drizzle(pool), {
      migrationsFolder: path.resolve("src/server/db/migrations"),
    });
    console.log("Migrations applied.");
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error("Migration failed:", error);
  process.exit(1);
});
