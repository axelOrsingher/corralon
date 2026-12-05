// `pnpm db:seed`: wipes the local database, re-applies the migrations and loads the demo data
// of a building-materials yard in Tandil: master data plus two months of operations through the
// real services. Repeatable: every run on the same day leaves the same demo.
import "dotenv/config";

import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import * as schema from "../../src/server/db/schema";
import { getResettableDatabaseUrl, wipeAndMigrate } from "../db/reset-database";

import { DEMO_PASSWORD, USERS } from "./data/company";
import { seedDatabase } from "./seed";

async function main() {
  const started = Date.now();
  const pool = new Pool({ connectionString: getResettableDatabaseUrl("db:seed") });
  try {
    await wipeAndMigrate(pool);

    const { master, operations } = await seedDatabase(drizzle(pool, { schema }));

    const row = (label: string, value: string | number) =>
      console.log(`  ${label.padEnd(30)}${String(value).padStart(16)}`);
    console.log("Master data loaded:");
    for (const [table, count] of Object.entries(master)) row(table, count);

    console.log("Documents (type, status):");
    let total = 0;
    for (const [key, count] of Object.entries(operations.documents)) {
      row(key, count);
      total += count;
    }
    row("total", total);

    row("cash invoices (counter)", operations.counterTickets);
    row("business days with them", operations.businessDays);

    console.log("Current accounts, stock and stockpiles:");
    row("receivables (ARS)", operations.receivables);
    row("customers that owe", operations.debtors);
    row("customer credit (ARS)", operations.customerCredit);
    row("customers with credit", operations.customersWithCredit);
    row("articles with negative stock", operations.articlesWithNegativeStock);
    row("invoices pending delivery", operations.pendingDeliveries);
    row("delivered, not invoiced", operations.deliveredNotInvoiced);
    row(
      "stockpile customers",
      `${operations.stockpileCustomers} (${operations.stockpileCustomersPending} pending)`,
    );
    row("stockpile articles owed", operations.stockpileArticlesOwed);
    row("stockpile shortages", operations.stockpileShortages);
    row("price changes in window", operations.priceChangesInWindow);

    console.log(`Demo users (password "${DEMO_PASSWORD}"):`);
    for (const user of USERS) {
      console.log(`  ${user.role.padEnd(18)}${user.email}`);
    }
    console.log(`Done in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error("Seed failed:", error);
  process.exit(1);
});
