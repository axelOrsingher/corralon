import { and, asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DomainError } from "@/domain/errors";
import { sum } from "@/domain/money";
import { createMockAuthorizer } from "@/server/arca/mock";
import { runMigrations } from "@/server/db/migrate";
import * as schema from "@/server/db/schema";
import {
  articles,
  currentStock,
  customers,
  documentItems,
  documents,
  stockMovements,
  users,
} from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { seedMasterData } from "../../../../scripts/seed/master";
import { createDbMockStore } from "../arca-mock-store";

import { createQuote, defaultInvoicingOptions, issueDeliveryNote, issueInvoice, issueSale } from "./index";

/**
 * Concurrent partial deliveries (T12, DECISIONES 64) on the Postgres of docker-compose
 * (127.0.0.1:5433), in its own throwaway database: PGlite has a single connection. Skipped when
 * that Postgres is not reachable. `T10_TEST_PG_URL` overrides the maintenance connection.
 */
const ADMIN_URL =
  process.env.T10_TEST_PG_URL ?? "postgres://corralon:corralon@127.0.0.1:5433/postgres";
const TEST_DATABASE = "corralon_test_t12";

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

describe.skipIf(!available)("delivery notes on real Postgres (concurrent)", () => {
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

  it("concurrent partial deliveries of one invoice never exceed it, and stock = -delivered", async () => {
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

    // Quote 10 -> invoice 10: deliveries race through both branches of the chain.
    const quote = await createQuote(db, { customerId: customer!.id, items: [{ articleId: article!.id, quantity: "10" }] }, actor);
    const invoice = await issueInvoice(db, authorizer, { originId: quote.id, paymentTerm: "account" }, actor, defaultInvoicingOptions());
    expect(invoice.status).toBe("authorized");
    const [quoteLine] = await db.select().from(documentItems).where(eq(documentItems.documentId, quote.id));
    const [invoiceLine] = await db.select().from(documentItems).where(eq(documentItems.documentId, invoice.id));

    const attempts = Array.from({ length: 24 }, (_, index) =>
      issueDeliveryNote(
        db,
        index % 3 === 0
          ? { originId: quote.id, selection: [{ originItemId: quoteLine!.id, quantity: "1" }] }
          : { originId: invoice.id, selection: [{ originItemId: invoiceLine!.id, quantity: "1" }] },
        actor,
      ),
    );
    const results = await Promise.allSettled(attempts);
    const rejected = results.filter((result) => result.status === "rejected");
    for (const result of rejected) {
      expect(result.reason).toBeInstanceOf(DomainError);
      expect((result.reason as DomainError).code).toBe("conversion_quantity_exceeded");
    }
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(10);

    const notes = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.type, "delivery_note"), eq(documents.status, "issued")));
    expect(notes).toHaveLength(10);
    const movements = await db.select().from(stockMovements).where(eq(stockMovements.articleId, article!.id));
    expect(sum(movements.map((row) => row.quantity)).toFixed(3)).toBe("-10.000");
    const [stock] = await db.select().from(currentStock).where(eq(currentStock.articleId, article!.id));
    expect(stock!.quantity).toBe("-10.000");
  }, 120_000);

  it("issueSale: concurrent submits of the same clientRequestId give one invoice and one delivery", async () => {
    const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
    const actor = { userId: admin!.id };
    const [customer] = await db
      .select({ id: customers.id })
      .from(customers)
      .where(and(eq(customers.vatCondition, "final_consumer"), eq(customers.active, true)))
      .orderBy(asc(customers.id))
      .limit(1);
    const [article] = await db.select({ id: articles.id }).from(articles).orderBy(asc(articles.id)).offset(1).limit(1);
    const store = createDbMockStore(db);

    for (const mode of ["unavailable", "none"] as const) {
      const authorizer = createMockAuthorizer({ store, failure: { mode } });
      const input = {
        customerId: customer!.id,
        items: [{ articleId: article!.id, quantity: "2" }],
        paymentTerm: "account" as const,
        deliverNow: true,
        clientRequestId: `concurrent-sale-${mode}`,
      };
      const results = await Promise.all(
        Array.from({ length: 5 }, () => issueSale(db, authorizer, input, actor, defaultInvoicingOptions())),
      );
      const invoiceIds = new Set(results.map((result) => result.invoice.id));
      expect(invoiceIds.size).toBe(1);
      expect(results.filter((result) => !result.reused)).toHaveLength(1);
      expect(results.every((result) => result.delivery.status === "delivered")).toBe(true);
      const notes = await db
        .select({ id: documents.id })
        .from(documents)
        .where(and(eq(documents.originId, results[0]!.invoice.id), eq(documents.type, "delivery_note")));
      expect(notes).toHaveLength(1);
    }
    const [stock] = await db.select().from(currentStock).where(eq(currentStock.articleId, article!.id));
    expect(stock!.quantity).toBe("-4.000");
  }, 120_000);
});
