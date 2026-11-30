import { and, asc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { DomainError } from "@/domain/errors";
import { createInMemoryMockStore, createMockAuthorizer } from "@/server/arca/mock";
import type { InvoiceAuthorizer } from "@/server/arca/types";
import { articles, company, customers, users } from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";
import type { Db } from "@/server/db/types";
import { createDbMockStore } from "@/server/services/arca-mock-store";
import { getDocument, issueInvoice } from "@/server/services/documents";

import { seedMasterData } from "../../../scripts/seed/master";

import { DocumentPdfError } from "./errors";
import { buildDocumentPdf, getAuthorizedVoucher, isIssuedByMock } from "./load";
import { renderDocumentPdf } from "./render";
import { pdfErrorResponse } from "./responses";
import { extractPdfText } from "./test-support";

let testDb: TestDb;
let db: Db;
let actor: { userId: number };
let finalConsumer: number;
let article: number;
/** One "other ARCA" for every `memory` invoice: its numbering continues across tests. */
const memoryStore = createInMemoryMockStore();

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  await seedMasterData(db);
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
  actor = { userId: admin!.id };
  const [customer] = await db
    .select({ id: customers.id })
    .from(customers)
    .where(and(eq(customers.vatCondition, "final_consumer"), eq(customers.active, true)))
    .orderBy(asc(customers.id))
    .limit(1);
  finalConsumer = customer!.id;
  await db
    .update(customers)
    .set({ docType: "dni", docNumber: "28456789", legalName: "Martínez, Juan Pablo" })
    .where(eq(customers.id, finalConsumer));
  const [row] = await db
    .select({ id: articles.id })
    .from(articles)
    .where(eq(articles.active, true))
    .orderBy(asc(articles.id))
    .limit(1);
  article = row!.id;
}, 120_000);

afterAll(async () => {
  await testDb?.close();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function qrPayload(url: string): Record<string, unknown> {
  const payload = new URL(url).searchParams.get("p")!;
  return JSON.parse(Buffer.from(payload, "base64").toString("utf8")) as Record<string, unknown>;
}

/**
 * An authorized invoice B. `db`: the mock with its voucher store in the database, as the app
 * runs it. `memory`: a mock whose vouchers are NOT in `arca_mock_vouchers` (as if another
 * authorizer issued it), on its own point of sale so the numbers do not collide; with
 * `realEnvironment` it presents itself as the REAL authorizer of that environment, which is what
 * the attempt records (migration 0005).
 */
async function invoice(store: "db" | "memory", realEnvironment?: "homologation" | "production") {
  const mock = createMockAuthorizer({
    store: store === "db" ? createDbMockStore(db) : memoryStore,
  });
  const authorizer: InvoiceAuthorizer =
    realEnvironment === undefined
      ? mock
      : {
          mode: "real",
          environment: realEnvironment,
          getLastAuthorizedNumber: (key) => mock.getLastAuthorizedNumber(key),
          authorize: (request) => mock.authorize(request),
          queryVoucher: (key) => mock.queryVoucher(key),
        };
  if (store === "memory") await db.update(company).set({ arcaPointOfSale: 9 });
  try {
    const result = await issueInvoice(
      db,
      authorizer,
      { customerId: finalConsumer, items: [{ articleId: article, quantity: "2" }], paymentTerm: "account" },
      actor,
    );
    expect(result.status).toBe("authorized");
    return (await getDocument(db, result.id))!;
  } finally {
    if (store === "memory") await db.update(company).set({ arcaPointOfSale: 3 });
  }
}

describe("buildDocumentPdf: a reprint shows what ARCA authorized", () => {
  it("keeps the QR and the customer's fiscal identity after the customer changes", async () => {
    const document = await invoice("db");
    const before = await buildDocumentPdf(db, document, { realEnvironment: "production" });
    expect(before.customer).toMatchObject({ docType: "dni", docNumber: "28456789", vatCondition: "final_consumer" });
    expect(qrPayload(before.authorization!.qrUrl)).toMatchObject({ tipoDocRec: 96, nroDocRec: 28456789 });

    // The customer becomes a registered company with a CUIT, and moves.
    await db
      .update(customers)
      .set({ docType: "cuit", docNumber: "30712345671", vatCondition: "vat_registered", address: "Nueva 123" })
      .where(eq(customers.id, finalConsumer));
    try {
      const reprint = await buildDocumentPdf(db, (await getDocument(db, document.id))!, {
        realEnvironment: "production",
      });
      expect(reprint.authorization!.qrUrl).toBe(before.authorization!.qrUrl);
      expect(reprint.customer).toEqual({ ...before.customer, address: "Nueva 123" });
      expect(reprint.priceMode).toBe("vat_included");

      const text = extractPdfText(await renderDocumentPdf(reprint));
      expect(text).toContain("28.456.789");
      expect(text).toContain("Consumidor final");
      expect(text).not.toContain("30-71234567-1");
    } finally {
      await db
        .update(customers)
        .set({ docType: "dni", docNumber: "28456789", vatCondition: "final_consumer", address: null })
        .where(eq(customers.id, finalConsumer));
    }
  });

  it("reads the authorized attempt's request", async () => {
    const document = await invoice("db");
    const voucher = await getAuthorizedVoucher(db, document);
    expect(voucher).toMatchObject({
      number: document.number,
      pointOfSale: document.pointOfSale,
      voucherType: 6,
      customer: { docType: 96, docNumber: "28456789", vatConditionId: 5 },
      amounts: { total: document.total },
    });
  });
});

describe("buildDocumentPdf: DEMO follows who authorized the document", () => {
  it("always marks a CAE the mock issued, even with the real authorizer in production", async () => {
    const document = await invoice("db");
    expect(
      await isIssuedByMock(db, { pointOfSale: document.pointOfSale, voucherType: 6, number: document.number!, cae: document.cae! }),
    ).toBe(true);
    // Today's configuration: real authorizer against production.
    vi.stubEnv("ARCA_MODE", "real");
    vi.stubEnv("ARCA_ENV", "production");
    vi.stubEnv("ARCA_ALLOW_PRODUCTION", "true");
    vi.stubEnv("ARCA_CUIT", "30715832469");
    vi.stubEnv("ARCA_CERT_PATH", "/nonexistent/cert.pem");
    vi.stubEnv("ARCA_KEY_PATH", "/nonexistent/key.pem");
    const printable = await buildDocumentPdf(db, document);
    expect(printable.demo).toBe(true);
    expect(extractPdfText(await renderDocumentPdf(printable))).toContain("DOCUMENTO NO VÁLIDO COMO FACTURA — DEMO");
  });

  it("never marks a production CAE, and marks a homologation one, whatever ARCA_ENV says today", async () => {
    // Authorized outside the mock's store, by "the real authorizer" in production.
    const document = await invoice("memory", "production");
    expect(
      await isIssuedByMock(db, { pointOfSale: document.pointOfSale, voucherType: 6, number: document.number!, cae: document.cae! }),
    ).toBe(false);
    const production = await buildDocumentPdf(db, document, { realEnvironment: "production" });
    expect(production.demo).toBe(false);
    expect(extractPdfText(await renderDocumentPdf(production))).not.toContain("DEMO");
    // The attempt recorded production: switching ARCA_ENV to homologation later changes nothing.
    vi.stubEnv("ARCA_MODE", "mock");
    vi.stubEnv("ARCA_ENV", "homologation");
    expect((await buildDocumentPdf(db, document)).demo).toBe(false);

    // Authorized in homologation: demo even if ARCA_ENV says production today.
    const homologation = await invoice("memory", "homologation");
    expect((await buildDocumentPdf(db, homologation, { realEnvironment: "production" })).demo).toBe(true);
  });

  it("marks a CAE the mock issued from the recorded authorizer, even if its voucher store is gone", async () => {
    // In-memory store: the voucher is not in arca_mock_vouchers, but the attempt says `mock`.
    const document = await invoice("memory");
    expect((await buildDocumentPdf(db, document, { realEnvironment: "production" })).demo).toBe(true);
  });

  it("does not mark quotes or delivery notes", async () => {
    const document = await invoice("db");
    // Same data seen as a quote: not fiscal, never demo.
    const quote = await buildDocumentPdf(
      db,
      { ...document, type: "quote", letter: "X", status: "issued", cae: null, caeDueDate: null },
      { realEnvironment: "homologation" },
    );
    expect(quote.demo).toBe(false);
  });
});

describe("pdfErrorResponse", () => {
  it("answers 409 for a document without PDF and 422 for a business rule, in Spanish", async () => {
    const notAuthorized = pdfErrorResponse(new DocumentPdfError("fiscal_not_authorized"))!;
    expect(notAuthorized.status).toBe(409);
    expect(await notAuthorized.text()).toContain("todavía no tiene CAE");

    const domain = pdfErrorResponse(new DomainError("company_not_configured"))!;
    expect(domain.status).toBe(422);
    const text = await domain.text();
    expect(text.startsWith("No se pudo generar el PDF: ")).toBe(true);
    expect(text).not.toContain("company_not_configured");
    expect(domain.headers.get("Content-Type")).toContain("text/plain");

    expect(pdfErrorResponse(new Error("boom"))).toBeNull();
  });

  it("maps a missing company to 422 through buildDocumentPdf", async () => {
    const document = await invoice("db");
    const [row] = await db.select().from(company);
    await db.delete(company);
    try {
      const error = await buildDocumentPdf(db, document, { realEnvironment: "production" }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(DomainError);
      expect(pdfErrorResponse(error)!.status).toBe(422);
    } finally {
      // `id` is GENERATED ALWAYS: the restored row gets a new one.
      const restored = Object.fromEntries(
        Object.entries(row!).filter(([key]) => key !== "id"),
      ) as typeof company.$inferInsert;
      await db.insert(company).values(restored);
    }
  });
});
