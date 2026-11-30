import { and, asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { isDomainError } from "@/domain/errors";
import { sum, toDecimal, toMoneyString } from "@/domain/money";
import { createMockAuthorizer } from "@/server/arca/mock";
import { runMigrations } from "@/server/db/migrate";
import * as schema from "@/server/db/schema";
import {
  accountBalances,
  accountMovements,
  articles,
  customers,
  paymentApplications,
  users,
} from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { seedMasterData } from "../../../scripts/seed/master";

import { listOpenInvoices } from "./accounts";
import { createDbMockStore } from "./arca-mock-store";
import { applyReceiptBalance, createReceipt, issueInvoice } from "./documents";

/**
 * Applications under real concurrency (T16): PGlite has a single connection, so this runs
 * against the Postgres of docker-compose (127.0.0.1:5433) in its own throwaway database.
 * Skipped when that Postgres is not reachable. `T10_TEST_PG_URL` overrides the maintenance
 * connection (same as T10's and T11's tests).
 */
const ADMIN_URL =
  process.env.T10_TEST_PG_URL ?? "postgres://corralon:corralon@127.0.0.1:5433/postgres";
const TEST_DATABASE = "corralon_test_t16";

function testDatabaseUrl(): string {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${TEST_DATABASE}`;
  return url.toString();
}

async function postgresAvailable(): Promise<boolean> {
  const client = new Client({ connectionString: ADMIN_URL, connectionTimeoutMillis: 1500 });
  try {
    await client.connect();
    await client.query("select 1");
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function adminQuery(sqlText: string): Promise<void> {
  const client = new Client({ connectionString: ADMIN_URL });
  await client.connect();
  try {
    await client.query(sqlText);
  } finally {
    await client.end();
  }
}

const available = await postgresAvailable();

describe.skipIf(!available)("receipts on real Postgres (concurrent)", () => {
  let pool: Pool;
  let db: Db;
  let actor: { userId: number };
  let customerId: number;
  let articleId: number;

  beforeAll(async () => {
    await adminQuery(`drop database if exists ${TEST_DATABASE} with (force)`);
    await adminQuery(`create database ${TEST_DATABASE}`);
    pool = new Pool({ connectionString: testDatabaseUrl(), max: 20 });
    const database = drizzle(pool, { schema });
    await runMigrations(database);
    await seedMasterData(database);
    db = database;
    const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
    actor = { userId: admin!.id };
    const [customer] = await db
      .select({ id: customers.id })
      .from(customers)
      .where(and(eq(customers.vatCondition, "final_consumer"), eq(customers.active, true)))
      .orderBy(asc(customers.id))
      .limit(1);
    customerId = customer!.id;
    const [article] = await db.select({ id: articles.id }).from(articles).orderBy(asc(articles.id)).limit(1);
    articleId = article!.id;
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (available) await adminQuery(`drop database if exists ${TEST_DATABASE} with (force)`);
  });

  async function newInvoice(net: string) {
    const result = await issueInvoice(
      db,
      createMockAuthorizer({ store: createDbMockStore(db) }),
      { customerId, items: [{ articleId, quantity: "1", unitPrice: net }], paymentTerm: "account" },
      actor,
    );
    expect(result.status).toBe("authorized");
    return result;
  }

  async function appliedTo(invoiceId: number): Promise<string> {
    const rows = await db
      .select({ amount: paymentApplications.amount })
      .from(paymentApplications)
      .where(eq(paymentApplications.documentId, invoiceId));
    return toMoneyString(sum(rows.map((row) => row.amount)));
  }

  it("concurrent receipts for the same invoice never apply more than its open amount", async () => {
    const invoice = await newInvoice("1000.00"); // 1210.00
    const outcomes = await Promise.allSettled(
      Array.from({ length: 12 }, () =>
        createReceipt(
          db,
          {
            customerId,
            payments: [{ method: "cash", amount: "300" }],
            applications: [{ documentId: invoice.id, amount: "300" }],
          },
          actor,
        ),
      ),
    );
    const succeeded = outcomes.filter((outcome) => outcome.status === "fulfilled");
    const failed = outcomes.filter((outcome) => outcome.status === "rejected");
    // 4 × 300 = 1200 fit in 1210; a fifth would not.
    expect(succeeded).toHaveLength(4);
    for (const outcome of failed) {
      expect(isDomainError(outcome.reason) && outcome.reason.code).toBe("application_exceeds_open_amount");
    }
    expect(await appliedTo(invoice.id)).toBe("1200.00");
    const [open] = await listOpenInvoices(db, customerId);
    expect(open).toMatchObject({ id: invoice.id, open: "10.00" });
  }, 120_000);

  it("new receipts and later applications of unapplied credit, racing for two invoices", async () => {
    const first = await newInvoice("100.00"); // 121.00
    const second = await newInvoice("200.00"); // 242.00
    // Receipts with credit to spare, applied later while new receipts come in.
    const credits = await Promise.all(
      Array.from({ length: 4 }, () =>
        createReceipt(db, { customerId, payments: [{ method: "transfer", amount: "100" }] }, actor),
      ),
    );
    const tasks = [
      ...credits.map((credit, index) =>
        applyReceiptBalance(
          db,
          {
            receiptId: credit.id,
            applications:
              index % 2 === 0
                ? [{ documentId: first.id, amount: "60" }, { documentId: second.id, amount: "40" }]
                : [{ documentId: second.id, amount: "70" }, { documentId: first.id, amount: "30" }],
          },
          actor,
        ),
      ),
      ...Array.from({ length: 6 }, (_, index) =>
        createReceipt(
          db,
          {
            customerId,
            payments: [{ method: "cash", amount: "50" }],
            applications: [{ documentId: index % 2 === 0 ? first.id : second.id, amount: "50" }],
          },
          actor,
        ),
      ),
    ];
    const outcomes = await Promise.allSettled(tasks);
    for (const outcome of outcomes) {
      if (outcome.status === "rejected") {
        // Only "not enough left" is acceptable; a deadlock or anything else fails the test.
        expect(isDomainError(outcome.reason) && outcome.reason.code).toBe("application_exceeds_open_amount");
      }
    }
    expect(toDecimal(await appliedTo(first.id)).lessThanOrEqualTo("121.00")).toBe(true);
    expect(toDecimal(await appliedTo(second.id)).lessThanOrEqualTo("242.00")).toBe(true);

    // And the balance is still the sum of the movements.
    const movements = await db
      .select({ amount: accountMovements.amount })
      .from(accountMovements)
      .where(eq(accountMovements.customerId, customerId));
    const [view] = await db
      .select({ balance: accountBalances.balance })
      .from(accountBalances)
      .where(eq(accountBalances.customerId, customerId));
    expect(view!.balance).toBe(toMoneyString(sum(movements.map((row) => row.amount))));
  }, 120_000);

  it("concurrent submits with the same clientRequestId create one receipt", async () => {
    const invoice = await newInvoice("10.00"); // 12.10
    const input = {
      customerId,
      payments: [{ method: "cash" as const, amount: "12.10" }],
      applications: [{ documentId: invoice.id, amount: "12.10" }],
      clientRequestId: "concurrent-cobro-1",
    };
    const results = await Promise.all(Array.from({ length: 8 }, () => createReceipt(db, input, actor)));
    expect(new Set(results.map((result) => result.id)).size).toBe(1);
    expect(results.filter((result) => result.reused !== true)).toHaveLength(1);
    expect(await appliedTo(invoice.id)).toBe("12.10");
  }, 120_000);

  it("concurrent later applications never go beyond the customer's credit", async () => {
    // A fresh customer: an opening balance of 500 and two receipts of 400 unapplied leave a
    // credit of 300 in all, even though the receipts' own remainders add up to 800.
    const [fresh] = await db
      .insert(customers)
      .values({ legalName: "Cliente crédito concurrente", vatCondition: "final_consumer" })
      .returning({ id: customers.id });
    const freshId = fresh!.id;
    await db.insert(accountMovements).values({ customerId: freshId, amount: "500.00", documentId: null });
    const receipts = await Promise.all(
      [1, 2].map(() => createReceipt(db, { customerId: freshId, payments: [{ method: "cash", amount: "400" }] }, actor)),
    );
    const later = await issueInvoice(
      db,
      createMockAuthorizer({ store: createDbMockStore(db) }),
      { customerId: freshId, items: [{ articleId, quantity: "1", unitPrice: "1000.00" }], paymentTerm: "account" },
      actor,
    ); // 1210
    expect(later.status).toBe("authorized");
    const outcomes = await Promise.allSettled(
      receipts.flatMap((receipt) =>
        [1, 2].map(() =>
          applyReceiptBalance(db, { receiptId: receipt.id, applications: [{ documentId: later.id, amount: "150" }] }, actor),
        ),
      ),
    );
    for (const outcome of outcomes) {
      if (outcome.status === "rejected") {
        expect(isDomainError(outcome.reason) && outcome.reason.code).toBe("receipt_credit_already_used");
      }
    }
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(2);
    expect(await appliedTo(later.id)).toBe("300.00");
  }, 120_000);
});
