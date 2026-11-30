import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DomainError } from "@/domain/errors";
import { toDecimal } from "@/domain/money";
import { createInMemoryMockStore, createMockAuthorizer, type MockFailure } from "@/server/arca/mock";
import {
  articles,
  currentStock,
  customers,
  documentItems,
  documents,
  pendingStockpile,
  stockpileMovements,
  users,
} from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";
import type { Db } from "@/server/db/types";

import { seedMasterData } from "../../../../scripts/seed/master";
import { getCustomerStockpile } from "../stockpiles";

import {
  createQuote,
  getStockpileCreditPreview,
  issueCreditNote,
  issueInvoice,
  issueStockpileDelivery,
  retryPendingInvoice,
  voidStockpileDelivery,
} from "./index";

/**
 * Random sequences of stockpile operations (invoices direct and from quotes, opening balances,
 * deliveries, voids, partial and total credit notes, retries; ARCA answering, unreachable,
 * rejecting or losing the answer) for one customer, checking after every step that:
 *
 * - the `pending_stockpile` view is the sum of the movements and never negative, nor below what
 *   credit notes awaiting CAE reserve;
 * - invoice + credit-note movements match the authorized stockpile documents' items;
 * - stock moved exactly by the deliveries (net of voids);
 * and, periodically, that the screen (open sources) and the credit rule (`creditableNow`) agree.
 * Deterministic (seeded) and bounded so it stays fast.
 */

const STEPS = 120;
const SEEDS = [12345, 777, 4242];

let testDb: TestDb;
let db: Db;
let actor: { userId: number };
let articleIds: number[] = [];
const store = createInMemoryMockStore();
const failures: MockFailure[] = [
  { mode: "none" },
  { mode: "none" },
  { mode: "unavailable" },
  { mode: "rejected" },
  { mode: "lost_response", calls: 1 },
];

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  await seedMasterData(db);
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
  actor = { userId: admin!.id };
  articleIds = (
    await db.select({ id: articles.id }).from(articles).where(eq(articles.active, true)).orderBy(asc(articles.id)).limit(3)
  ).map((row) => row.id);
}, 120_000);

afterAll(async () => {
  await testDb?.close();
});

function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  return {
    next,
    pick<T>(values: readonly T[]): T {
      return values[Math.floor(next() * values.length)]!;
    },
  };
}

interface State {
  invoices: number[];
  deliveries: number[];
  pending: number[];
}

const OPS = ["inv", "inv", "quote_inv", "opening", "deliver", "deliver", "deliver", "void", "credit_part", "credit_total", "retry"] as const;

async function step(customerId: number, state: State, rnd: ReturnType<typeof random>): Promise<string> {
  const op = rnd.pick(OPS);
  const authorizer = createMockAuthorizer({ store, failure: rnd.pick(failures) });
  const track = (result: { id: number; status: string }) => {
    if (result.status === "pending_cae") state.pending.push(result.id);
    return result.status;
  };
  try {
    switch (op) {
      case "inv": {
        const result = await issueInvoice(
          db,
          authorizer,
          {
            customerId,
            items: [
              { articleId: rnd.pick(articleIds), quantity: String(1 + Math.floor(rnd.next() * 10)), unitPrice: "10.00" },
              { articleId: rnd.pick(articleIds), quantity: "1.5", unitPrice: "20.00" },
            ],
            paymentTerm: rnd.pick(["account", "cash"] as const),
            isStockpile: true,
          },
          actor,
        );
        state.invoices.push(result.id);
        return `${op}:${track(result)}`;
      }
      case "quote_inv": {
        const quote = await createQuote(
          db,
          { customerId, items: [{ articleId: rnd.pick(articleIds), quantity: "4", unitPrice: "10.00" }] },
          actor,
        );
        const result = await issueInvoice(db, authorizer, { originId: quote.id, paymentTerm: "account", isStockpile: true }, actor);
        state.invoices.push(result.id);
        return `${op}:${track(result)}`;
      }
      case "opening":
        await db.insert(stockpileMovements).values({ customerId, articleId: rnd.pick(articleIds), quantity: "3" });
        return `${op}:ok`;
      case "deliver": {
        const result = await issueStockpileDelivery(
          db,
          {
            customerId,
            items: [
              { articleId: rnd.pick(articleIds), quantity: String(1 + Math.floor(rnd.next() * 6)) },
              { articleId: rnd.pick(articleIds), quantity: "0.5" },
            ],
          },
          actor,
        );
        state.deliveries.push(result.id);
        return `${op}:ok`;
      }
      case "void":
        if (state.deliveries.length === 0) return `${op}:skip`;
        await voidStockpileDelivery(db, rnd.pick(state.deliveries), actor, "prueba");
        return `${op}:ok`;
      case "credit_part": {
        if (state.invoices.length === 0) return `${op}:skip`;
        const invoiceId = rnd.pick(state.invoices);
        const [line] = await db
          .select()
          .from(documentItems)
          .where(eq(documentItems.documentId, invoiceId))
          .orderBy(asc(documentItems.id));
        const result = await issueCreditNote(
          db,
          authorizer,
          { invoiceId, selection: [{ originItemId: line!.id, quantity: "1" }] },
          actor,
        );
        return `${op}:${track(result)}`;
      }
      case "credit_total": {
        if (state.invoices.length === 0) return `${op}:skip`;
        return `${op}:${track(await issueCreditNote(db, authorizer, { invoiceId: rnd.pick(state.invoices) }, actor))}`;
      }
      case "retry":
        if (state.pending.length === 0) return `${op}:skip`;
        return `${op}:${(await retryPendingInvoice(db, createMockAuthorizer({ store }), rnd.pick(state.pending), actor)).status}`;
    }
  } catch (error) {
    // Only business rejections are expected (limits, nothing to credit, voided origin...).
    if (error instanceof DomainError) return `${op}:${error.code}`;
    throw error;
  }
}

async function checkInvariants(customerId: number, initialStock: Map<number, string>, label: string): Promise<void> {
  for (const articleId of articleIds) {
    const [view] = await db
      .select({ quantity: pendingStockpile.quantity })
      .from(pendingStockpile)
      .where(and(eq(pendingStockpile.customerId, customerId), eq(pendingStockpile.articleId, articleId)));
    const pending = toDecimal(view?.quantity ?? "0");
    const sums = await db.execute<{ total: string; fiscal: string; delivered: string }>(sql`
      select coalesce(sum(m.quantity), 0)::text as total,
        coalesce(sum(m.quantity) filter (where d.type in ('invoice', 'credit_note')), 0)::text as fiscal,
        coalesce(sum(m.quantity) filter (where d.type = 'delivery_note'), 0)::text as delivered
      from ${stockpileMovements} m left join ${documents} d on d.id = m.document_id
      where m.customer_id = ${customerId} and m.article_id = ${articleId}`);
    const row = (sums as unknown as { rows: { total: string; fiscal: string; delivered: string }[] }).rows[0]!;
    expect(pending.toFixed(3), `${label}: view = sum of movements`).toBe(toDecimal(row.total).toFixed(3));
    expect(pending.isNegative(), `${label}: pending never negative`).toBe(false);

    const expected = await db.execute<{ quantity: string; reserved: string }>(sql`
      select
        coalesce(sum(case when d.type = 'invoice' then i.quantity else -i.quantity end)
          filter (where d.status = 'authorized'), 0)::text as quantity,
        coalesce(sum(i.quantity) filter (where d.type = 'credit_note' and d.status = 'pending_cae'), 0)::text as reserved
      from ${documentItems} i join ${documents} d on d.id = i.document_id
      where d.customer_id = ${customerId} and d.is_stockpile and d.type in ('invoice', 'credit_note')
        and i.article_id = ${articleId}`);
    const fiscal = (expected as unknown as { rows: { quantity: string; reserved: string }[] }).rows[0]!;
    expect(toDecimal(row.fiscal).toFixed(3), `${label}: movements match authorized documents`).toBe(
      toDecimal(fiscal.quantity).toFixed(3),
    );
    expect(pending.minus(toDecimal(fiscal.reserved)).isNegative(), `${label}: reserved <= pending`).toBe(false);

    const [stock] = await db.select().from(currentStock).where(eq(currentStock.articleId, articleId));
    expect(
      toDecimal(stock!.quantity).minus(toDecimal(initialStock.get(articleId)!)).toFixed(3),
      `${label}: stock moved by the deliveries`,
    ).toBe(toDecimal(row.delivered).toFixed(3));
  }
}

/** The screen and the credit rule agree: per invoice and article, open pending = creditable now. */
async function checkScreenMatchesCreditRule(customerId: number, invoices: readonly number[], label: string) {
  const detail = (await getCustomerStockpile(db, customerId))!;
  for (const article of detail.articles) {
    const open = detail.openSources
      .flatMap((source) => source.lines)
      .filter((line) => line.articleId === article.articleId)
      .reduce((total, line) => total.plus(toDecimal(line.pending)), toDecimal("0"));
    expect(open.toFixed(3), `${label}: open sources add up to what can be withdrawn`).toBe(
      toDecimal(article.available).toFixed(3),
    );
    expect(
      toDecimal(article.invoiced).minus(toDecimal(article.credited)).minus(toDecimal(article.delivered)).toFixed(3),
      `${label}: totals`,
    ).toBe(toDecimal(article.pending).toFixed(3));
  }
  const authorized = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.customerId, customerId), eq(documents.type, "invoice"), eq(documents.status, "authorized")));
  for (const { id } of authorized) {
    if (!invoices.includes(id)) continue;
    const preview = await getStockpileCreditPreview(db, id);
    const source = detail.openSources.find((entry) => entry.documentId === id);
    for (const articleId of new Set(preview.map((line) => line.articleId))) {
      const now = preview
        .filter((line) => line.articleId === articleId)
        .reduce((total, line) => total.plus(toDecimal(line.creditableNow)), toDecimal("0"));
      const shown = toDecimal(source?.lines.find((line) => line.articleId === articleId)?.pending ?? "0");
      expect(now.toFixed(3), `${label}: invoice ${id} article ${articleId}`).toBe(shown.toFixed(3));
    }
  }
}

describe("stockpile random sequences (invariants)", () => {
  it.each(SEEDS)("seed %i", async (seed) => {
    const rnd = random(seed);
    const [customer] = await db
      .insert(customers)
      .values({ legalName: `Acopio aleatorio ${seed}`, vatCondition: "final_consumer" })
      .returning({ id: customers.id });
    const customerId = customer!.id;
    const initialStock = new Map<number, string>();
    for (const articleId of articleIds) {
      const [row] = await db.select().from(currentStock).where(eq(currentStock.articleId, articleId));
      initialStock.set(articleId, row!.quantity);
    }
    const state: State = { invoices: [], deliveries: [], pending: [] };
    const outcomes = new Map<string, number>();
    for (let index = 0; index < STEPS; index += 1) {
      const outcome = await step(customerId, state, rnd);
      outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
      await checkInvariants(customerId, initialStock, `step ${index} ${outcome}`);
      if (index % 10 === 9) await checkScreenMatchesCreditRule(customerId, state.invoices, `step ${index}`);
    }
    await checkScreenMatchesCreditRule(customerId, state.invoices, "end");
    // The sequence exercised the interesting paths.
    const seen = [...outcomes.keys()].join(" ");
    expect(seen).toContain("deliver:ok");
    expect(seen).toMatch(/credit_(part|total):authorized/);
  }, 240_000);
});
