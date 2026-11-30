import { and, asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMockAuthorizer } from "@/server/arca/mock";
import { runMigrations } from "@/server/db/migrate";
import * as schema from "@/server/db/schema";
import {
  accountMovements,
  articles,
  customers,
  documents,
  fiscalSequenceLeases,
  users,
} from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { seedMasterData } from "../../../../scripts/seed/master";
import { createDbMockStore } from "../arca-mock-store";

import { issueInvoice, retryPendingInvoice } from "./index";

/**
 * Fiscal numbering under real concurrency (DECISIONES 58): PGlite has a single connection, so
 * this runs against the Postgres of docker-compose (127.0.0.1:5433) in its own throwaway
 * database, with the DB-backed mock store as ARCA. Skipped when that Postgres is not
 * reachable. `T10_TEST_PG_URL` overrides the maintenance connection (same as T10's test).
 */
const ADMIN_URL =
  process.env.T10_TEST_PG_URL ?? "postgres://corralon:corralon@127.0.0.1:5433/postgres";
const TEST_DATABASE = "corralon_test_t11";
const PER_LETTER = 15;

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

describe.skipIf(!available)("fiscal numbering on real Postgres (concurrent)", () => {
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

  it(`${PER_LETTER} concurrent invoices per letter get consecutive numbers, no gaps or duplicates`, async () => {
    const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
    const actor = { userId: admin!.id };
    const pick = async (vatCondition: "vat_registered" | "final_consumer") => {
      const [row] = await db
        .select({ id: customers.id })
        .from(customers)
        .where(and(eq(customers.vatCondition, vatCondition), eq(customers.active, true)))
        .orderBy(asc(customers.id))
        .limit(1);
      return row!.id;
    };
    const customerA = await pick("vat_registered");
    const customerB = await pick("final_consumer");
    const [article] = await db.select({ id: articles.id }).from(articles).orderBy(asc(articles.id)).limit(1);
    const store = createDbMockStore(db);
    // Every 4th send loses its answer (ARCA authorized it): the next issue of that sequence has
    // to adopt it before taking a number, or numbers would repeat or skip.
    const authorizer = createMockAuthorizer({ store });
    const lossy = createMockAuthorizer({ store, failure: { mode: "lost_response", calls: 1_000 } });

    const results = await Promise.all(
      Array.from({ length: PER_LETTER * 2 }, (_, index) =>
        issueInvoice(
          db,
          index % 4 === 3 ? lossy : authorizer,
          {
            customerId: index % 2 === 0 ? customerA : customerB,
            items: [{ articleId: article!.id, quantity: String(index + 1) }],
            paymentTerm: "account",
          },
          actor,
        ),
      ),
    );
    // Whatever is still pending (its lost answer not adopted yet) is resolved by a retry.
    for (const result of results) {
      if (result.status === "pending_cae") await retryPendingInvoice(db, authorizer, result.id, actor);
    }

    const expected = Array.from({ length: PER_LETTER }, (_, index) => index + 1);
    for (const letter of ["A", "B"] as const) {
      const rows = await db
        .select({ id: documents.id, number: documents.number, status: documents.status })
        .from(documents)
        .where(and(eq(documents.type, "invoice"), eq(documents.letter, letter)))
        .orderBy(asc(documents.number));
      expect(rows.map((row) => row.status)).toEqual(expected.map(() => "authorized"));
      expect(rows.map((row) => row.number)).toEqual(expected);
      const voucherType = letter === "A" ? 1 : 6;
      expect(
        (await store.listVouchers())
          .filter((voucher) => voucher.voucherType === voucherType)
          .map((voucher) => voucher.number),
      ).toEqual(expected);
      for (const row of rows) {
        expect(await db.select().from(accountMovements).where(eq(accountMovements.documentId, row.id))).toHaveLength(1);
      }
    }
    expect(await db.select().from(fiscalSequenceLeases)).toEqual([]);
  }, 120_000);
});
