import { and, asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DomainError } from "@/domain/errors";
import { sum } from "@/domain/money";
import { createMockAuthorizer } from "@/server/arca/mock";
import { runMigrations } from "@/server/db/migrate";
import * as schema from "@/server/db/schema";
import { articles, customers, pendingStockpile, stockMovements, users } from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { seedMasterData } from "../../../../scripts/seed/master";
import { createDbMockStore } from "../arca-mock-store";

import { issueInvoice, issueStockpileDelivery } from "./index";

/**
 * Concurrent stockpile deliveries (T17) on the Postgres of docker-compose (127.0.0.1:5433), in
 * its own throwaway database: PGlite has a single connection. Skipped when that Postgres is not
 * reachable. `T10_TEST_PG_URL` overrides the maintenance connection.
 */
const ADMIN_URL =
  process.env.T10_TEST_PG_URL ?? "postgres://corralon:corralon@127.0.0.1:5433/postgres";
const TEST_DATABASE = "corralon_test_t17";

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

describe.skipIf(!available)("stockpile deliveries on real Postgres (concurrent)", () => {
  let pool: Pool;
  let db: Db;

  beforeAll(async () => {
    await adminQuery(`drop database if exists ${TEST_DATABASE} with (force)`);
    await adminQuery(`create database ${TEST_DATABASE}`);
    pool = new Pool({ connectionString: testDatabaseUrl(), max: 20 });
    const database = drizzle(pool, { schema });
    await runMigrations(database);
    await seedMasterData(database);
    db = database;
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    if (available) await adminQuery(`drop database if exists ${TEST_DATABASE} with (force)`);
  });

  it("concurrent deliveries for one customer + article never exceed what is pending", async () => {
    const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
    const actor = { userId: admin!.id };
    const [customer] = await db
      .select({ id: customers.id })
      .from(customers)
      .where(and(eq(customers.vatCondition, "final_consumer"), eq(customers.active, true)))
      .orderBy(asc(customers.id))
      .limit(1);
    const [article] = await db.select({ id: articles.id }).from(articles).orderBy(asc(articles.id)).limit(1);
    const authorizer = createMockAuthorizer({ store: createDbMockStore(db) });

    // Two stockpile invoices (6 + 4): the pool is per customer + article.
    for (const quantity of ["6", "4"]) {
      const invoice = await issueInvoice(
        db,
        authorizer,
        { customerId: customer!.id, items: [{ articleId: article!.id, quantity }], paymentTerm: "account", isStockpile: true },
        actor,
      );
      expect(invoice.status).toBe("authorized");
    }

    const attempts = Array.from({ length: 24 }, (_, index) =>
      issueStockpileDelivery(
        db,
        { customerId: customer!.id, items: [{ articleId: article!.id, quantity: index % 4 === 0 ? "2" : "1" }] },
        actor,
      ),
    );
    const results = await Promise.allSettled(attempts);
    for (const result of results) {
      if (result.status === "rejected") {
        expect(result.reason).toBeInstanceOf(DomainError);
        expect((result.reason as DomainError).code).toBe("stockpile_delivery_exceeds_pending");
      }
    }
    const [pending] = await db
      .select()
      .from(pendingStockpile)
      .where(and(eq(pendingStockpile.customerId, customer!.id), eq(pendingStockpile.articleId, article!.id)));
    const movements = await db.select().from(stockMovements).where(eq(stockMovements.articleId, article!.id));
    const delivered = sum(movements.map((row) => row.quantity)).negated();
    // Never more than the 10 paid; the pending is exactly what was not delivered.
    expect(delivered.lessThanOrEqualTo(10)).toBe(true);
    expect(pending!.quantity).toBe(`${(10 - delivered.toNumber()).toFixed(3)}`);
    // With 24 attempts for 10 units the pool is exhausted (or a single unit left after a 2).
    expect(delivered.greaterThanOrEqualTo(9)).toBe(true);
    expect(pending!.quantity.startsWith("-")).toBe(false);
  }, 120_000);

  it("a concurrent double submit with one clientRequestId issues ONE delivery note", async () => {
    const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
    const actor = { userId: admin!.id };
    const [customer] = await db
      .select({ id: customers.id })
      .from(customers)
      .where(and(eq(customers.vatCondition, "final_consumer"), eq(customers.active, true)))
      .orderBy(asc(customers.id))
      .offset(1)
      .limit(1);
    const [article] = await db.select({ id: articles.id }).from(articles).orderBy(asc(articles.id)).offset(1).limit(1);
    const authorizer = createMockAuthorizer({ store: createDbMockStore(db) });
    const invoice = await issueInvoice(
      db,
      authorizer,
      { customerId: customer!.id, items: [{ articleId: article!.id, quantity: "10" }], paymentTerm: "account", isStockpile: true },
      actor,
    );
    expect(invoice.status).toBe("authorized");
    const input = { customerId: customer!.id, items: [{ articleId: article!.id, quantity: "3" }], clientRequestId: "double-click" };
    const results = await Promise.all(Array.from({ length: 6 }, () => issueStockpileDelivery(db, input, actor)));
    expect(new Set(results.map((result) => result.id)).size).toBe(1);
    expect(results.filter((result) => result.reused !== true)).toHaveLength(1);
    const [pending] = await db
      .select()
      .from(pendingStockpile)
      .where(and(eq(pendingStockpile.customerId, customer!.id), eq(pendingStockpile.articleId, article!.id)));
    expect(pending!.quantity).toBe("7.000");
  }, 120_000);
});
