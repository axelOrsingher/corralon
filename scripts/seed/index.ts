// `pnpm db:seed`: wipes the local database, re-applies the migrations and loads the demo data
// of a building-materials yard in Tandil. Repeatable: every run leaves the same demo.
import "dotenv/config";

import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import * as schema from "../../src/server/db/schema";
import { getResettableDatabaseUrl, wipeAndMigrate } from "../db/reset-database";

import { DEMO_PASSWORD, USERS } from "./data/company";
import { seedDatabase } from "./seed";

async function main() {
  const pool = new Pool({ connectionString: getResettableDatabaseUrl("db:seed") });
  try {
    await wipeAndMigrate(pool);

    const { master } = await seedDatabase(drizzle(pool, { schema }));

    console.log("Master data loaded:");
    for (const [table, count] of Object.entries(master)) {
      console.log(`  ${table.padEnd(18)}${String(count).padStart(6)}`);
    }
    console.log(`Demo users (password "${DEMO_PASSWORD}"):`);
    for (const user of USERS) {
      console.log(`  ${user.role.padEnd(18)}${user.email}`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error("Seed failed:", error);
  process.exit(1);
});
