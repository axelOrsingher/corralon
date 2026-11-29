import { and, asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DomainError } from "@/domain/errors";
import { toDecimal } from "@/domain/money";
import { runMigrations } from "@/server/db/migrate";
import * as schema from "@/server/db/schema";
import {
  articles,
  customers,
  documentItems,
  documents,
  documentSequences,
  users,
} from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { seedMasterData } from "../../../../scripts/seed/master";

import {
  assertWithinOriginCapacity,
  createFromOrigin,
  createQuote,
  getConversionStatus,
} from "./index";
import { convertDocument, issueDraft, movementsWrittenByCaller } from "./internal";

/**
 * Numbering and conversions under real concurrency (DECISIONES 23, 49 and 50). PGlite has a
 * single connection, so
 * this runs against the Postgres of docker-compose (127.0.0.1:5433) in a throwaway database
 * that is created, migrated, seeded and dropped here. It never touches the `corralon`
 * database. When that Postgres is not reachable the suite is skipped, so `pnpm test` works
 * without Docker. `T10_TEST_PG_URL` overrides the maintenance connection.
 */
const ADMIN_URL =
  process.env.T10_TEST_PG_URL ?? "postgres://corralon:corralon@127.0.0.1:5433/postgres";
const TEST_DATABASE = "corralon_test_t10";
const CONCURRENT_QUOTES = 30;
const CONCURRENT_CONVERSIONS = 20;
const QUOTE_QUANTITY = 10;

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

describe.skipIf(!available)("internal numbering on real Postgres (concurrent)", () => {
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

  it(`gives numbers 1..${CONCURRENT_QUOTES} with no gaps or duplicates`, async () => {
    const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
    const [customer] = await db
      .select({ id: customers.id })
      .from(customers)
      .where(eq(customers.active, true))
      .orderBy(asc(customers.id))
      .limit(1);
    const someArticles = await db
      .select({ id: articles.id })
      .from(articles)
      .orderBy(asc(articles.id))
      .limit(3);
    const actor = { userId: admin!.id };

    const results = await Promise.all(
      Array.from({ length: CONCURRENT_QUOTES }, (_, index) =>
        createQuote(
          db,
          {
            customerId: customer!.id,
            items: someArticles.map((article) => ({
              articleId: article.id,
              quantity: String(index + 1),
            })),
          },
          actor,
        ),
      ),
    );

    const returned = results.map((result) => result.number!).sort((a, b) => a - b);
    const expected = Array.from({ length: CONCURRENT_QUOTES }, (_, index) => index + 1);
    expect(returned).toEqual(expected);

    const stored = await db
      .select({ number: documents.number })
      .from(documents)
      .where(eq(documents.type, "quote"))
      .orderBy(asc(documents.number));
    expect(stored.map((row) => row.number)).toEqual(expected);

    const [sequence] = await db
      .select({ lastNumber: documentSequences.lastNumber })
      .from(documentSequences)
      .where(eq(documentSequences.type, "quote"));
    expect(sequence!.lastNumber).toBe(CONCURRENT_QUOTES);
  }, 60_000);

  it("concurrent conversions through different branches never exceed the quote", async () => {
    const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
    const [customer] = await db
      .select({ id: customers.id })
      .from(customers)
      .where(eq(customers.active, true))
      .orderBy(asc(customers.id))
      .limit(1);
    const [article] = await db.select({ id: articles.id }).from(articles).orderBy(asc(articles.id)).limit(1);
    const actor = { userId: admin!.id };

    // Quote 10 -> invoice 10 (authorized, as T11 does it). Deliveries can come from either
    // branch: from the quote directly or from the invoice.
    const quote = await createQuote(
      db,
      { customerId: customer!.id, items: [{ articleId: article!.id, quantity: String(QUOTE_QUANTITY) }] },
      actor,
    );
    const invoice = await createFromOrigin(db, { originId: quote.id, type: "invoice" }, actor);
    await db.transaction(async (tx) => {
      await assertWithinOriginCapacity(tx, invoice.id);
      await tx
        .update(documents)
        .set({ status: "authorized", number: 1, cae: "70000000000001" })
        .where(eq(documents.id, invoice.id));
    });
    const [quoteItem] = await db.select().from(documentItems).where(eq(documentItems.documentId, quote.id));
    const [invoiceItem] = await db
      .select()
      .from(documentItems)
      .where(eq(documentItems.documentId, invoice.id));

    // Drafts of 2 from the quote, issued concurrently with the conversions below.
    const drafts = await Promise.all(
      Array.from({ length: 6 }, () =>
        createFromOrigin(
          db,
          {
            originId: quote.id,
            type: "delivery_note",
            selection: [{ originItemId: quoteItem!.id, quantity: "2" }],
          },
          actor,
        ),
      ),
    );

    const movements = movementsWrittenByCaller("delivery_notes");
    const conversions = Array.from({ length: CONCURRENT_CONVERSIONS }, (_, index) => {
      const fromInvoice = index % 2 === 1;
      return db.transaction((tx) =>
        convertDocument(
          tx,
          {
            originId: fromInvoice ? invoice.id : quote.id,
            type: "delivery_note",
            status: "issued",
            selection: [
              { originItemId: fromInvoice ? invoiceItem!.id : quoteItem!.id, quantity: "1" },
            ],
          },
          actor,
          movements,
        ),
      );
    });
    const issues = drafts.map((draft) =>
      db.transaction((tx) => issueDraft(tx, draft.id, actor, movements)),
    );
    const results = await Promise.allSettled([...conversions, ...issues]);

    // Every failure is "not enough left", never a deadlock or another error.
    for (const result of results) {
      if (result.status === "rejected") {
        expect(result.reason).toBeInstanceOf(DomainError);
        expect((result.reason as DomainError).code).toBe("conversion_quantity_exceeded");
      }
    }

    const delivered = await db
      .select({ quantity: documentItems.quantity })
      .from(documentItems)
      .innerJoin(documents, eq(documents.id, documentItems.documentId))
      .where(and(eq(documents.type, "delivery_note"), eq(documents.status, "issued")));
    const total = delivered.reduce((sum, row) => sum.plus(row.quantity), toDecimal("0"));
    // More was asked (20 x 1 + 6 x 2) than the quote has: exactly the quote is delivered.
    expect(total.toFixed(3)).toBe(`${QUOTE_QUANTITY}.000`);

    const [status] = await getConversionStatus(db, quote.id);
    expect(status).toMatchObject({
      delivered: `${QUOTE_QUANTITY}.000`,
      remaining: { delivery_note: "0.000" },
    });
  }, 60_000);
});
