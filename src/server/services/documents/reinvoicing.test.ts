import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { allocateInvoiceable } from "@/domain/document-conversion";
import { chainViolations, subtreeOf } from "@/domain/document-conversion.testing";
import { DomainError } from "@/domain/errors";
import { createInMemoryMockStore, createMockAuthorizer, type MockFailure } from "@/server/arca/mock";
import { articles, customers, documentItems, documents, users } from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";
import type { Db } from "@/server/db/types";

import { seedMasterData } from "../../../../scripts/seed/master";
import { listDeliveredNotInvoiced, listPendingDeliveries } from "../stock";

import {
  createQuote,
  defaultInvoicingOptions,
  getConversionStatus,
  issueCreditNote,
  issueDeliveryNote,
  issueInvoice,
  issueSale,
  retryPendingInvoice,
  voidDeliveryNote,
} from "./index";
import { loadChain } from "./internal";

// Re-invoicing what hangs below an invoice, and the agreement between the domain rule
// (`getConversionStatus`, the conversion checks) and the lists (`listDeliveredNotInvoiced`,
// `listPendingDeliveries`): DECISIONES 87.

let testDb: TestDb;
let db: Db;
let actor: { userId: number };
let customerId: number;
const pool: number[] = [];
const nextArticle = () => {
  const id = pool.shift();
  if (id === undefined) throw new Error("out of test articles");
  return id;
};

const store = createInMemoryMockStore();
const arca = (failure: MockFailure = { mode: "none" }) => createMockAuthorizer({ store, failure });
const hooks = defaultInvoicingOptions();
const account = { paymentTerm: "account" as const };

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
}

async function lineOf(documentId: number) {
  const [line] = await db
    .select()
    .from(documentItems)
    .where(eq(documentItems.documentId, documentId))
    .orderBy(asc(documentItems.id));
  return line!;
}

async function statusOf(documentId: number) {
  return (await getConversionStatus(db, documentId))[0]!;
}

/** What `listDeliveredNotInvoiced` lists for the (single-line) delivery note, "0.000" if absent. */
async function listedOf(noteId: number): Promise<string> {
  const rows = await listDeliveredNotInvoiced(db, { customerId });
  return rows.find((row) => row.deliveryNoteId === noteId)?.items[0]?.notInvoiced ?? "0.000";
}

async function pendingOf(invoiceId: number): Promise<string> {
  const rows = await listPendingDeliveries(db, { customerId });
  return rows.find((row) => row.invoiceId === invoiceId)?.items[0]?.remaining ?? "0.000";
}

function directInvoice(articleId: number, quantity: string) {
  return issueInvoice(db, arca(), { customerId, items: [{ articleId, quantity }], ...account }, actor, hooks);
}

function creditNote(invoiceId: number, quantity: string | null, returnsGoods: boolean, failure?: MockFailure) {
  return (async () => {
    const line = await lineOf(invoiceId);
    return issueCreditNote(
      db,
      arca(failure),
      {
        invoiceId,
        ...(quantity === null ? {} : { selection: [{ originItemId: line.id, quantity }] }),
        returnsGoods,
      },
      actor,
      hooks,
    );
  })();
}

async function deliveryNotesFrom(originId: number) {
  return db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.originId, originId), eq(documents.type, "delivery_note")))
    .orderBy(asc(documents.id));
}

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  await seedMasterData(db);
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
  actor = { userId: admin!.id };
  const [customer] = await db
    .select({ id: customers.id })
    .from(customers)
    .where(and(eq(customers.vatCondition, "vat_registered"), eq(customers.active, true)))
    .orderBy(asc(customers.id))
    .limit(1);
  customerId = customer!.id;
  const rows = await db
    .select({ id: articles.id })
    .from(articles)
    .where(eq(articles.active, true))
    .orderBy(asc(articles.id))
    .limit(200);
  pool.push(...rows.map((row) => row.id));
}, 120_000);

afterAll(async () => {
  await testDb?.close();
});

describe("re-invoicing what hangs below an invoice (DECISIONES 87)", () => {
  it("invoice 10 -> delivery 10 -> total credit note WITHOUT return: invoiceable for 10, then 0", async () => {
    const invoice = await directInvoice(nextArticle(), "10");
    const note = await issueDeliveryNote(db, { originId: invoice.id }, actor);
    await creditNote(invoice.id, null, false);
    expect(await statusOf(note.id)).toMatchObject({ invoiced: "0.000", remaining: { invoice: "10.000" } });
    expect(await listedOf(note.id)).toBe("10.000");

    const again = await issueInvoice(db, arca(), { originId: note.id, ...account }, actor, hooks);
    expect(again.status).toBe("authorized");
    expect(await statusOf(note.id)).toMatchObject({ invoiced: "10.000", remaining: { invoice: "0.000" } });
    expect(await listedOf(note.id)).toBe("0.000");
    // Its goods already left: nothing to deliver from either invoice.
    expect(await pendingOf(again.id)).toBe("0.000");
    expect(await pendingOf(invoice.id)).toBe("0.000");
    expect(await codeOf(issueInvoice(db, arca(), { originId: note.id, ...account }, actor, hooks))).toBe(
      "nothing_left_to_convert",
    );
  });

  it("an annulled 'facturar y entregar' ticket whose goods stayed is invoiced again from its delivery note", async () => {
    const sale = await issueSale(
      db,
      arca(),
      { customerId, items: [{ articleId: nextArticle(), quantity: "10" }], ...account, deliverNow: true },
      actor,
      hooks,
    );
    await creditNote(sale.invoice.id, null, false);
    const [note] = await deliveryNotesFrom(sale.invoice.id);
    expect(await statusOf(note!.id)).toMatchObject({ invoiced: "0.000", remaining: { invoice: "10.000" } });
    expect(await listedOf(note!.id)).toBe("10.000");
  });

  it("invoice 10 -> delivery 10 -> credit note 4 WITH return: nothing to invoice", async () => {
    const invoice = await directInvoice(nextArticle(), "10");
    const note = await issueDeliveryNote(db, { originId: invoice.id }, actor);
    await creditNote(invoice.id, "4", true);
    expect(await statusOf(note.id)).toMatchObject({ invoiced: "10.000", remaining: { invoice: "0.000" } });
    expect(await listedOf(note.id)).toBe("0.000");
  });

  it("invoice 10 -> delivery 6 -> credit note 4 without return cancels the undelivered part: nothing to invoice", async () => {
    const invoice = await directInvoice(nextArticle(), "10");
    const line = await lineOf(invoice.id);
    const note = await issueDeliveryNote(
      db,
      { originId: invoice.id, selection: [{ originItemId: line.id, quantity: "6" }] },
      actor,
    );
    await creditNote(invoice.id, "4", false);
    expect(await statusOf(note.id)).toMatchObject({ invoiced: "6.000", remaining: { invoice: "0.000" } });
    expect(await listedOf(note.id)).toBe("0.000");
    expect(await pendingOf(invoice.id)).toBe("0.000");
  });

  it("quote -> invoice -> delivery -> credit note 4 without return: 4 to invoice across the whole chain", async () => {
    for (const from of ["note", "quote"] as const) {
      const quote = await createQuote(db, { customerId, items: [{ articleId: nextArticle(), quantity: "10" }] }, actor);
      const invoice = await issueInvoice(db, arca(), { originId: quote.id, ...account }, actor, hooks);
      const note = await issueDeliveryNote(db, { originId: invoice.id }, actor);
      await creditNote(invoice.id, "4", false);
      expect(await statusOf(note.id)).toMatchObject({ invoiced: "6.000", remaining: { invoice: "4.000" } });
      expect((await statusOf(quote.id)).remaining.invoice).toBe("4.000");
      expect(await listedOf(note.id)).toBe("4.000");

      const originId = from === "note" ? note.id : quote.id;
      await issueInvoice(db, arca(), { originId, ...account }, actor, hooks);
      // Once billed from either side, the other has nothing left: 4 in total, not 8.
      expect((await statusOf(quote.id)).remaining.invoice).toBe("0.000");
      expect((await statusOf(note.id)).remaining.invoice).toBe("0.000");
      expect(await listedOf(note.id)).toBe("0.000");
      for (const id of [quote.id, note.id]) {
        expect(await codeOf(issueInvoice(db, arca(), { originId: id, ...account }, actor, hooks))).toBe(
          "nothing_left_to_convert",
        );
      }
    }
  });

  it("quote 10 -> delivery 10 -> invoice from it -> credit note 4 with return: the quote is closed", async () => {
    const quote = await createQuote(db, { customerId, items: [{ articleId: nextArticle(), quantity: "10" }] }, actor);
    const note = await issueDeliveryNote(db, { originId: quote.id }, actor);
    const invoice = await issueInvoice(db, arca(), { originId: note.id, ...account }, actor, hooks);
    await creditNote(invoice.id, "4", true);
    expect((await statusOf(quote.id)).remaining.invoice).toBe("0.000");
    expect((await statusOf(note.id)).remaining.invoice).toBe("0.000");
    expect(await listedOf(note.id)).toBe("0.000");
    // Before the fix this authorized a 4 that could never be delivered.
    expect(await codeOf(issueInvoice(db, arca(), { originId: quote.id, ...account }, actor, hooks))).toBe(
      "nothing_left_to_convert",
    );
  });

  it("delivered first, invoice annulled: re-invoiced without return, closed with return", async () => {
    const kept = await issueDeliveryNote(db, { customerId, items: [{ articleId: nextArticle(), quantity: "10" }] }, actor);
    const first = await issueInvoice(db, arca(), { originId: kept.id, ...account }, actor, hooks);
    await creditNote(first.id, null, false);
    expect(await listedOf(kept.id)).toBe("10.000");
    expect((await issueInvoice(db, arca(), { originId: kept.id, ...account }, actor, hooks)).status).toBe("authorized");

    const back = await issueDeliveryNote(db, { customerId, items: [{ articleId: nextArticle(), quantity: "10" }] }, actor);
    const second = await issueInvoice(db, arca(), { originId: back.id, ...account }, actor, hooks);
    await creditNote(second.id, null, true);
    expect(await listedOf(back.id)).toBe("0.000");
    expect(await codeOf(issueInvoice(db, arca(), { originId: back.id, ...account }, actor, hooks))).toBe(
      "nothing_left_to_convert",
    );
    expect(await codeOf(issueDeliveryNote(db, { originId: second.id }, actor))).toBe("nothing_left_to_convert");
  });

  it("quote -> invoice -> total credit note (nothing delivered): invoiced again from the quote", async () => {
    const quote = await createQuote(db, { customerId, items: [{ articleId: nextArticle(), quantity: "10" }] }, actor);
    const invoice = await issueInvoice(db, arca(), { originId: quote.id, ...account }, actor, hooks);
    await creditNote(invoice.id, null, false);
    const again = await issueInvoice(db, arca(), { originId: quote.id, ...account }, actor, hooks);
    expect(again.status).toBe("authorized");
    expect(await pendingOf(again.id)).toBe("10.000");
  });

  it("a credit note still pending CAE reopens nothing until it is authorized", async () => {
    const invoice = await directInvoice(nextArticle(), "10");
    const note = await issueDeliveryNote(db, { originId: invoice.id }, actor);
    const credit = await creditNote(invoice.id, null, false, { mode: "unavailable" });
    expect(credit.status).toBe("pending_cae");
    expect((await statusOf(note.id)).remaining.invoice).toBe("0.000");
    expect(await listedOf(note.id)).toBe("0.000");
    expect((await retryPendingInvoice(db, arca(), credit.id, actor, hooks)).status).toBe("authorized");
    expect((await statusOf(note.id)).remaining.invoice).toBe("10.000");
    expect(await listedOf(note.id)).toBe("10.000");
  });

  it("seed shape: invoice 1500 -> delivery 1500 -> credit note 80 without return: list and detail both say 80", async () => {
    const invoice = await directInvoice(nextArticle(), "1500");
    const note = await issueDeliveryNote(db, { originId: invoice.id }, actor);
    await creditNote(invoice.id, "80", false);
    expect(await statusOf(note.id)).toMatchObject({ invoiced: "1420.000", remaining: { invoice: "80.000" } });
    expect(await listedOf(note.id)).toBe("80.000");
  });

  it("voiding a delivery note that was invoiced again leaves both invoices deliverable", async () => {
    const invoice = await directInvoice(nextArticle(), "10");
    const note = await issueDeliveryNote(db, { originId: invoice.id }, actor);
    await creditNote(invoice.id, "4", false);
    const again = await issueInvoice(db, arca(), { originId: note.id, ...account }, actor, hooks);
    await voidDeliveryNote(db, note.id, actor, "prueba");
    // 6 + 4 billed, nothing out: the first invoice delivers up to 10, the re-invoice up to 4
    // (bounded by the first one, so never more than 10 in total).
    expect(await pendingOf(invoice.id)).toBe("10.000");
    expect(await pendingOf(again.id)).toBe("4.000");
    await issueDeliveryNote(db, { originId: invoice.id }, actor);
    expect(await pendingOf(again.id)).toBe("0.000");
  });

  it("quote delivered by two notes, partly invoiced from the quote: the list shares what is left, newest first", async () => {
    const quote = await createQuote(db, { customerId, items: [{ articleId: nextArticle(), quantity: "10" }] }, actor);
    const line = await lineOf(quote.id);
    const older = await issueDeliveryNote(db, { originId: quote.id, selection: [{ originItemId: line.id, quantity: "6" }] }, actor);
    const newer = await issueDeliveryNote(db, { originId: quote.id, selection: [{ originItemId: line.id, quantity: "4" }] }, actor);
    await issueInvoice(db, arca(), { originId: quote.id, selection: [{ originItemId: line.id, quantity: "5" }], ...account }, actor, hooks);
    // Each one alone could be invoiced up to what the quote still bills (5)...
    expect((await statusOf(older.id)).remaining.invoice).toBe("5.000");
    expect((await statusOf(newer.id)).remaining.invoice).toBe("4.000");
    // ...but the list adds up to 5: the newest first.
    expect(await listedOf(newer.id)).toBe("4.000");
    expect(await listedOf(older.id)).toBe("1.000");
  });
});

describe("property: random chains through the services agree with the domain and the lists", () => {
  it("never bills beyond the root or what can be delivered; lists == domain", async () => {
    let seed = 12345;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)]!;
    const n = (value: string) => Number(value);
    const failures: string[] = [];
    const fail = (message: string) => {
      if (failures.length < 20) failures.push(message);
    };
    type Doc = { id: number; type: "quote" | "dn" | "invoice" | "nc"; voided?: boolean };
    let accepted = 0;
    let rejected = 0;

    for (let c = 0; c < 30; c += 1) {
      const articleId = nextArticle();
      const docs: Doc[] = [];
      const trace: string[] = [];
      const start = pick(["quote", "quote", "dn", "invoice"] as const);
      const item = [{ articleId, quantity: "10" }];
      if (start === "quote") docs.push({ id: (await createQuote(db, { customerId, items: item }, actor)).id, type: "quote" });
      else if (start === "dn") docs.push({ id: (await issueDeliveryNote(db, { customerId, items: item }, actor)).id, type: "dn" });
      else docs.push({ id: (await issueInvoice(db, arca(), { customerId, items: item, ...account }, actor, hooks)).id, type: "invoice" });
      trace.push(`${start}#${docs[0]!.id}`);
      const rootItemId = (await lineOf(docs[0]!.id)).id;

      for (let step = 0; step < 8; step += 1) {
        const live = docs.filter((doc) => !doc.voided && (doc.type !== "nc" || rnd() < 0.3));
        if (live.length === 0) break;
        const origin = pick(live);
        const action =
          origin.type === "quote"
            ? pick(["invoice", "dn"] as const)
            : origin.type === "dn"
              ? pick(["invoice", "invoice", "void"] as const)
              : origin.type === "invoice"
                ? pick(["dn", "nc", "ncr", "nc_pending"] as const)
                : ("retry" as const);
        const line = await lineOf(origin.id);
        const status = await statusOf(origin.id);
        const target =
          action === "invoice" ? "invoice" : action === "dn" ? "delivery_note" : action.startsWith("nc") ? "credit_note" : null;
        const left = target === null ? 0 : n(status.remaining[target]);
        const quantity = pick([1, 2, 3, 4, 6, left, left, left + 1].filter((value) => value > 0));
        const label = `${action}(${quantity}) from ${origin.type}#${origin.id} [left ${left}]`;
        try {
          const selection = [{ originItemId: line.id, quantity: String(quantity) }];
          if (action === "void") {
            await voidDeliveryNote(db, origin.id, actor, "prueba");
            origin.voided = true;
          } else if (action === "retry") {
            const result = await retryPendingInvoice(db, arca(pick([{ mode: "none" }, { mode: "rejected" }] as const)), origin.id, actor, hooks);
            if (result.status === "voided") origin.voided = true;
          } else {
            let id: number;
            if (action === "invoice") id = (await issueInvoice(db, arca(), { originId: origin.id, selection, ...account }, actor, hooks)).id;
            else if (action === "dn") id = (await issueDeliveryNote(db, { originId: origin.id, selection }, actor)).id;
            else {
              const failure: MockFailure = action === "nc_pending" ? { mode: "unavailable" } : { mode: "none" };
              id = (await issueCreditNote(db, arca(failure), { invoiceId: origin.id, selection, returnsGoods: action === "ncr" }, actor, hooks)).id;
            }
            docs.push({ id, type: action === "dn" ? "dn" : action === "invoice" ? "invoice" : "nc" });
            if (target !== null && quantity > left) fail(`accepted beyond the domain: ${trace.join(" > ")} > ${label}`);
          }
          accepted += 1;
          trace.push(`${label} OK`);
        } catch (error) {
          rejected += 1;
          const code = error instanceof DomainError ? error.code : String(error);
          trace.push(`${label} X ${code}`);
          if (!(error instanceof DomainError)) fail(`non-domain error ${code}: ${trace.join(" > ")}`);
          else if (target !== null && quantity <= left && code !== "returns_exceed_delivered" && code !== "invalid_conversion") {
            fail(`rejected within the domain (${code}): ${trace.join(" > ")}`);
          }
        }

        // Invariants of the whole chain (domain helper, same rule as everything else).
        const T = trace.join(" > ");
        const chain = await loadChain(db, docs[0]!.id);
        for (const violation of chainViolations(chain, rootItemId)) fail(`${violation}: ${T}`);

        // The lists equal the domain.
        const pending = await listPendingDeliveries(db, { customerId });
        const listed = await listDeliveredNotInvoiced(db, { customerId });
        const items = subtreeOf(chain, rootItemId);
        const notes = items
          .filter((node) => node.documentType === "delivery_note" && node.documentStatus === "issued")
          .sort((a, b) => b.documentId - a.documentId || b.id - a.id);
        const allocated = allocateInvoiceable(items, notes.map((node) => node.id));
        for (const note of notes) {
          const got = listed.find((row) => row.deliveryNoteId === note.documentId)?.items[0]?.notInvoiced ?? "0.000";
          const expected = allocated.get(note.id)?.toFixed(3) ?? "0.000";
          if (got !== expected) fail(`listDeliveredNotInvoiced dn#${note.documentId} ${got} != domain ${expected}: ${T}`);
          const st = await statusOf(note.documentId);
          if (n(got) > n(st.remaining.invoice)) fail(`listed above remaining.invoice dn#${note.documentId}: ${T}`);
          if (n(st.invoiced) + n(st.remaining.invoice) > n(st.quantity) + 1e-9) {
            fail(`dn#${note.documentId} invoiced + remaining > quantity ${JSON.stringify(st)}: ${T}`);
          }
        }
        for (const doc of docs) {
          if (doc.type !== "invoice" || doc.voided) continue;
          const st = await statusOf(doc.id);
          const [row] = await db.select({ status: documents.status }).from(documents).where(eq(documents.id, doc.id));
          if (row!.status !== "authorized") continue;
          const got = pending.find((p) => p.invoiceId === doc.id)?.items[0]?.remaining ?? "0.000";
          if (n(got) !== n(st.remaining.delivery_note)) {
            fail(`listPendingDeliveries inv#${doc.id} ${got} != domain ${st.remaining.delivery_note}: ${T}`);
          }
          if (n(st.remaining.credit_note) !== n(st.quantity) - n(st.credited)) fail(`credit remaining: ${T}`);
        }
      }
    }
    expect(failures).toEqual([]);
    // The generator does exercise both paths.
    expect(accepted).toBeGreaterThan(50);
    expect(rejected).toBeGreaterThan(10);
  }, 600_000);
});
