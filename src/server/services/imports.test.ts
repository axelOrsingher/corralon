import { and, asc, count, desc, eq, isNotNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DomainError } from "@/domain/errors";
import {
  type ColumnMapping,
  IMPORT_KINDS,
  type ImportKind,
  type NormalizedRow,
} from "@/domain/import";
import { buildTemplate } from "@/domain/import/templates";
import { csvBytes, customXlsxBytes } from "@/domain/import/test-fixtures";
import { toDecimal } from "@/domain/money";
import { applyPercentage, marginPrice } from "@/domain/pricing";
import { roundUnitPrice } from "@/domain/totals";
import {
  accountBalances,
  accountMovements,
  articles,
  auditLog,
  categories,
  currentStock,
  customers,
  documentItems,
  documents,
  pendingStockpile,
  priceHistory,
  priceListImports,
  priceLists,
  prices,
  stockMovements,
  stockpileMovements,
  suppliers,
  users,
} from "@/server/db/schema";
import { createInMemoryMockStore, createMockAuthorizer } from "@/server/arca/mock";
import { createTestDb, type TestDb } from "@/server/db/testing";
import type { Db } from "@/server/db/types";

import { buildCuit } from "../../../scripts/seed/data/tax-id";
import { seedMasterData } from "../../../scripts/seed/master";

import {
  applyImport,
  checkArticleRows,
  columnLetter,
  IMPORT_AUDIT_ENTITY,
  type ImportFileInput,
  type ImportOptions,
  type ImportRequest,
  inspectImportFile,
  listImportHistory,
  previewImport,
  translateImportWriteError,
} from "./imports";
import { issueCreditNote, issueInvoice, issueStockpileDelivery, retryPendingInvoice } from "./documents";
import { changeArticleCost } from "./pricing";

let testDb: TestDb;
let db: Db;
let actor: { userId: number };
let marginLists: { id: number; defaultMargin: string }[];
let fixedListId: number;

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  await seedMasterData(db);
  const [admin] = await db.select().from(users).where(eq(users.role, "admin"));
  actor = { userId: admin!.id };
  const lists = await db.select().from(priceLists).orderBy(asc(priceLists.id));
  marginLists = lists
    .filter((list) => list.type === "margin")
    .map((list) => ({ id: list.id, defaultMargin: list.defaultMargin! }));
  // A hand-priced list: imports must never write prices into it.
  const [fixed] = await db
    .insert(priceLists)
    .values({ name: "Especial importación", type: "fixed" })
    .returning();
  fixedListId = fixed!.id;
}, 120_000);

afterAll(async () => {
  await testDb.close();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function csv(name: string, lines: readonly string[]): ImportFileInput {
  return { name, bytes: csvBytes(`${lines.join("\r\n")}\r\n`) };
}

async function prepare<K extends ImportKind>(
  kind: K,
  file: ImportFileInput,
  options: ImportOptions<K> = {},
) {
  const inspection = await inspectImportFile(kind, file);
  const request: ImportRequest<K> = {
    kind,
    file,
    sheet: { sheetIndex: inspection.sheetIndex, headerRow: inspection.headerRowNumber },
    mapping: inspection.suggestedMapping as ColumnMapping<K>,
    options: { costsIncludeVat: inspection.suggestedCostsIncludeVat ?? false, ...options },
  };
  const preview = await previewImport(db, request);
  return { inspection, request, preview };
}

async function runImport<K extends ImportKind>(
  kind: K,
  file: ImportFileInput,
  options: ImportOptions<K> = {},
  abortOnErrors = false,
) {
  const { inspection, request, preview } = await prepare(kind, file, options);
  const result = await applyImport(db, request, actor, {
    fingerprint: preview.fingerprint,
    abortOnErrors,
  });
  return { inspection, request, preview, result };
}

const COUNTED = {
  articles,
  prices,
  priceHistory,
  categories,
  suppliers,
  customers,
  accountMovements,
  stockMovements,
  stockpileMovements,
  priceListImports,
  auditLog,
} as const;

async function rowCounts(): Promise<Record<keyof typeof COUNTED, number>> {
  const entries = await Promise.all(
    Object.entries(COUNTED).map(async ([name, table]) => {
      const [row] = await db.select({ n: count() }).from(table);
      return [name, row!.n] as const;
    }),
  );
  return Object.fromEntries(entries) as Record<keyof typeof COUNTED, number>;
}

async function rejectionCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return error instanceof DomainError ? error.code : `not a DomainError: ${String(error)}`;
  }
  return "did not throw";
}

async function articleByCode(code: string) {
  const [row] = await db
    .select()
    .from(articles)
    .where(sql`lower(${articles.code}) = ${code.toLowerCase()}`);
  return row!;
}

/** Current price per list of an article (latest valid_from). */
async function currentPricesOf(articleId: number): Promise<Map<number, string>> {
  const rows = await db
    .selectDistinctOn([prices.priceListId], { listId: prices.priceListId, price: prices.price })
    .from(prices)
    .where(eq(prices.articleId, articleId))
    .orderBy(prices.priceListId, sql`${prices.validFrom} desc`, sql`${prices.id} desc`);
  return new Map(rows.map((row) => [row.listId, row.price]));
}

/** "1234.5" -> "1.234,50": how an Argentine Excel writes it as text. */
function esAr(value: string): string {
  const [integer, decimals = ""] = value.split(".");
  return `${integer!.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${decimals.padEnd(2, "0")}`;
}

// ---------------------------------------------------------------------------

describe("columnLetter", () => {
  it("names columns like Excel", () => {
    expect([0, 1, 25, 26, 27, 51, 52, 701, 702].map(columnLetter)).toEqual([
      "A",
      "B",
      "Z",
      "AA",
      "AB",
      "AZ",
      "BA",
      "ZZ",
      "AAA",
    ]);
  });
});

describe("the downloadable templates import end to end", () => {
  // Order matters: the balances refer to customers and articles of the earlier templates.
  const order: ImportKind[] = [
    "articles",
    "customers",
    "supplier_price_list",
    "opening_account_balances",
    "opening_stock",
    "opening_stockpile",
  ];
  expect(new Set(order)).toEqual(new Set(IMPORT_KINDS));

  it.each(order)("%s: applies, and re-importing the same file changes nothing", async (kind) => {
    const template = await buildTemplate(kind, "xlsx");
    const file = { name: template.fileName, bytes: template.bytes };
    const [supplier] = await db.select().from(suppliers).orderBy(asc(suppliers.id)).limit(1);
    const options = kind === "supplier_price_list" ? { supplierId: supplier!.id } : {};

    const first = await runImport(kind, file, options);
    expect(first.preview.diff.summary.error).toBe(0);
    expect(first.result.applied).toBeGreaterThan(0);

    const before = await rowCounts();
    const second = await runImport(kind, file, options);
    expect(second.preview.diff.summary.new + second.preview.diff.summary.changed).toBe(0);
    expect(second.result.applied).toBe(0);
    const after = await rowCounts();
    // Only the record of the import itself.
    expect(after).toEqual({
      ...before,
      auditLog: before.auditLog + 1,
      priceListImports: before.priceListImports + (kind === "supplier_price_list" ? 1 : 0),
    });
  });
});

describe("articles", () => {
  it("creates and updates articles, categories and suppliers; costs go through pricing", async () => {
    const cem = await articleByCode("CEM002");
    const longCode = "X".repeat(41);
    const file = csv("articulos.csv", [
      "Código;Descripción;Rubro;Unidad;Proveedor;Costo s/IVA",
      `cem002;${cem.description} (nueva);;;;9.999,99`,
      "IMP-001;Artículo importado de prueba;Rubro Importado;bolsa;Proveedor Importado SA;1.500,00",
      "IMP-002;Con unidad rara;;caja;;10",
      `${longCode};Código largo;;;;10`,
    ]);
    const before = await rowCounts();
    const { preview, result } = await runImport("articles", file);

    expect(preview.diff.summary).toMatchObject({
      total: 4,
      new: 1,
      changed: 1,
      error: 2,
      newCategories: ["Rubro Importado"],
      newSuppliers: ["Proveedor Importado SA"],
    });
    expect(result).toMatchObject({ applied: 2, skipped: 2 });

    const updated = await articleByCode("CEM002");
    expect(updated).toMatchObject({
      code: cem.code,
      description: `${cem.description} (nueva)`,
      cost: "9999.99",
      categoryId: cem.categoryId,
      supplierId: cem.supplierId,
    });
    const created = await articleByCode("IMP-001");
    const [category] = await db.select().from(categories).where(eq(categories.id, created.categoryId!));
    const [supplier] = await db.select().from(suppliers).where(eq(suppliers.id, created.supplierId!));
    expect(category!.name).toBe("Rubro Importado");
    expect(supplier!.legalName).toBe("Proveedor Importado SA");
    expect(created).toMatchObject({ cost: "1500.00", vatRate: "21.00", active: true });

    for (const article of [updated, created]) {
      const current = await currentPricesOf(article.id);
      for (const list of marginLists) {
        expect(current.get(list.id)).toBe(marginPrice(article.cost, list.defaultMargin));
      }
      expect(current.has(fixedListId)).toBe(false);
      const history = await db
        .select()
        .from(priceHistory)
        .where(and(eq(priceHistory.articleId, article.id), eq(priceHistory.source, "import")));
      expect(history.length).toBeGreaterThanOrEqual(1 + marginLists.length);
    }

    const after = await rowCounts();
    expect(after.articles).toBe(before.articles + 1);
    expect(after.categories).toBe(before.categories + 1);
    expect(after.suppliers).toBe(before.suppliers + 1);
    expect(after.priceHistory).toBe(before.priceHistory + 2 * (1 + marginLists.length));

    const audit = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, "articles"))
      .orderBy(asc(auditLog.id));
    expect(audit.find((row) => row.entityId === created.id)).toMatchObject({ action: "create" });
    expect(audit.filter((row) => row.entityId === updated.id).at(-1)).toMatchObject({
      action: "update",
      data: { changes: { cost: { from: cem.cost, to: "9999.99" } }, source: "import" },
    });

    const errors = preview.diff.rows.filter((row) => row.status === "error");
    expect(errors.flatMap((row) => row.errors.map((error) => error.code)).sort()).toEqual([
      "invalid_unit",
      "text_too_long",
    ]);
  });

  it("rejects units that the database does not have", () => {
    const rows: NormalizedRow<"articles">[] = [
      {
        rowNumber: 2,
        ok: true,
        warnings: [],
        record: {
          code: "A1",
          description: "Algo",
          category: null,
          unit: "kg",
          supplier: null,
          supplierCode: null,
          vatRate: null,
          cost: null,
          costIncludesVat: false,
        },
      },
    ];
    expect(checkArticleRows(rows, new Set(["kg"]))[0]!.ok).toBe(true);
    const [checked] = checkArticleRows(rows, new Set(["u"]));
    expect(checked).toEqual({
      rowNumber: 2,
      ok: false,
      errors: [{ code: "invalid_unit", field: "unit", params: { value: "kg" } }],
    });
  });
});

describe("supplier price list", () => {
  let supplierId: number;
  let listed: (typeof articles.$inferSelect)[];

  /** A real-looking list: merged title, blank row, header, comma decimals, unknown codes. */
  async function supplierFile(pct: string, extraRows: string[][] = []) {
    const bytes = await customXlsxBytes((workbook) => {
      const sheet = workbook.addWorksheet("Lista");
      sheet.addRow(["DISTRIBUIDORA DE PRUEBA - LISTA DE PRECIOS NOVIEMBRE 2026"]);
      sheet.mergeCells("A1:D1");
      sheet.addRow([]);
      sheet.addRow(["Cód. Art.", "Descripción", "Unidad", "Precio s/IVA"]);
      for (const article of listed) {
        sheet.addRow([article.supplierCode, article.description, "u", esAr(applyPercentage(article.cost, pct))]);
      }
      sheet.addRow(["ZZ-0001", "Artículo que no vendemos", "u", "1.000,00"]);
      sheet.addRow(["ZZ-0002", "Otro que no vendemos", "u", "2.500,50"]);
      for (const row of extraRows) sheet.addRow(row);
    });
    return { name: "lista-prueba.xlsx", bytes };
  }

  beforeAll(async () => {
    const [top] = await db
      .select({ id: articles.supplierId, n: count() })
      .from(articles)
      .where(and(isNotNull(articles.supplierId), isNotNull(articles.supplierCode)))
      .groupBy(articles.supplierId)
      .orderBy(sql`count(*) desc`)
      .limit(1);
    supplierId = top!.id!;
    listed = await db
      .select()
      .from(articles)
      .where(and(eq(articles.supplierId, supplierId), isNotNull(articles.supplierCode)))
      .orderBy(asc(articles.id))
      .limit(40);
    expect(listed).toHaveLength(40);
  });

  it("updates the costs, recalculates the margin lists and records the import", async () => {
    const file = await supplierFile("8");
    const before = await rowCounts();
    const { inspection, preview, result } = await runImport("supplier_price_list", file, { supplierId });

    expect(inspection.headerRowNumber).toBe(3);
    expect(inspection.suggestedCostsIncludeVat).toBe(false);
    const [supplierTotal] = await db
      .select({ n: count() })
      .from(articles)
      .where(eq(articles.supplierId, supplierId));
    expect(preview.diff.summary).toMatchObject({ total: 42, changed: 40, unmatched: 2, error: 0 });
    expect(preview.diff.summary.missingFromFile).toHaveLength(supplierTotal!.n - 40);
    expect(Number(preview.diff.summary.averageCostChangePct)).toBeCloseTo(8, 0);
    expect(result).toMatchObject({ applied: 40, historyRows: 40 * (1 + marginLists.length) });

    for (const article of listed) {
      const updated = await articleByCode(article.code);
      const expected = applyPercentage(article.cost, "8");
      expect(updated.cost).toBe(expected);
      const current = await currentPricesOf(article.id);
      for (const list of marginLists) {
        expect(current.get(list.id)).toBe(marginPrice(expected, list.defaultMargin));
      }
      expect(current.has(fixedListId)).toBe(false);
    }

    const after = await rowCounts();
    expect(after.priceHistory).toBe(before.priceHistory + 40 * (1 + marginLists.length));
    expect(after.prices).toBe(before.prices + 40 * marginLists.length);
    const [record] = await db
      .select()
      .from(priceListImports)
      .orderBy(sql`${priceListImports.id} desc`)
      .limit(1);
    expect(record).toMatchObject({
      supplierId,
      fileName: "lista-prueba.xlsx",
      rowCount: 42,
      userId: actor.userId,
    });
    expect(result.priceListImportId).toBe(record!.id);

    const history = await listImportHistory(db);
    expect(history[0]).toMatchObject({
      kind: "supplier_price_list",
      fileName: "lista-prueba.xlsx",
      total: 42,
      counts: { changed: 40, unmatched: 2 },
    });
    expect(history[0]!.supplierName).not.toBeNull();
    // The seed's lists (without audit row) are listed too.
    expect(history.some((entry) => entry.counts === null)).toBe(true);
  });

  it("re-importing the same list writes no prices or history", async () => {
    const before = await rowCounts();
    const { preview } = await runImport("supplier_price_list", await supplierFile("8"), { supplierId });
    expect(preview.diff.summary).toMatchObject({ changed: 0, unchanged: 40, unmatched: 2 });
    const after = await rowCounts();
    expect(after).toEqual({
      ...before,
      auditLog: before.auditLog + 1,
      priceListImports: before.priceListImports + 1,
    });
  });

  it("skips rows with errors, or writes nothing when asked to abort on errors", async () => {
    // The listed costs are now the +8 % ones: +5 % on top of them.
    listed = await Promise.all(listed.map((article) => articleByCode(article.code)));
    const file = await supplierFile("5", [["ZZ-0003", "Sin precio válido", "u", "abc"]]);

    const before = await rowCounts();
    const { request, preview } = await prepare("supplier_price_list", file, { supplierId });
    expect(preview.diff.summary).toMatchObject({ changed: 40, error: 1 });
    expect(
      await rejectionCode(
        applyImport(db, request, actor, { fingerprint: preview.fingerprint, abortOnErrors: true }),
      ),
    ).toBe("import_has_errors");
    expect(await rowCounts()).toEqual(before);

    const result = await applyImport(db, request, actor, { fingerprint: preview.fingerprint });
    expect(result).toMatchObject({ applied: 40, skipped: 1 });
  });

  it("refuses a stale preview and a preview applied twice", async () => {
    listed = await Promise.all(listed.map((article) => articleByCode(article.code)));
    const { request, preview } = await prepare("supplier_price_list", await supplierFile("3"), {
      supplierId,
    });

    // Someone changes a cost by hand after the preview.
    await changeArticleCost(db, { articleId: listed[0]!.id, cost: "1.00" }, actor);
    const before = await rowCounts();
    expect(
      await rejectionCode(applyImport(db, request, actor, { fingerprint: preview.fingerprint })),
    ).toBe("import_preview_stale");
    expect(await rowCounts()).toEqual(before);

    // A fresh preview applies once; the same fingerprint a second time is stale.
    const fresh = await previewImport(db, request);
    await applyImport(db, request, actor, { fingerprint: fresh.fingerprint });
    expect(
      await rejectionCode(applyImport(db, request, actor, { fingerprint: fresh.fingerprint })),
    ).toBe("import_preview_stale");
  });

  it("rolls everything back when a write fails in the middle", async () => {
    listed = await Promise.all(listed.map((article) => articleByCode(article.code)));
    const { request, preview } = await prepare("supplier_price_list", await supplierFile("10"), {
      supplierId,
    });
    const before = await rowCounts();
    // The costs are updated before the history rows; a user that does not exist makes the
    // history insert fail (foreign key) after that.
    await expect(
      applyImport(db, request, { userId: 999_999 }, { fingerprint: preview.fingerprint }),
    ).rejects.toThrow();
    expect(await rowCounts()).toEqual(before);
    for (const article of listed) {
      expect((await articleByCode(article.code)).cost).toBe(article.cost);
    }
  });

  it("takes the VAT out of a VAT-included list with each article's rate", async () => {
    listed = await Promise.all(listed.map((article) => articleByCode(article.code)));
    const gross = (article: (typeof listed)[number]) =>
      roundUnitPrice(
        toDecimal(applyPercentage(article.cost, "2")).times(toDecimal(article.vatRate).dividedBy(100).plus(1)),
      );
    const file = csv("lista-con-iva.csv", [
      "Cód. Art.;Descripción;Precio c/IVA",
      ...listed.map((article) => `${article.supplierCode};${article.description};${esAr(gross(article))}`),
    ]);
    const { inspection, result } = await runImport("supplier_price_list", file, { supplierId });
    expect(inspection.suggestedCostsIncludeVat).toBe(true);
    expect(result.applied).toBe(40);
    for (const article of listed) {
      const expected = roundUnitPrice(
        toDecimal(gross(article)).dividedBy(toDecimal(article.vatRate).dividedBy(100).plus(1)),
      );
      expect((await articleByCode(article.code)).cost).toBe(expected);
    }
  });

  it("requires the supplier and the VAT answer", async () => {
    const file = await supplierFile("1");
    const inspection = await inspectImportFile("supplier_price_list", file);
    const base: ImportRequest<"supplier_price_list"> = {
      kind: "supplier_price_list",
      file,
      sheet: {},
      mapping: inspection.suggestedMapping,
      options: { costsIncludeVat: false, supplierId },
    };
    expect(await rejectionCode(previewImport(db, { ...base, options: { costsIncludeVat: false } }))).toBe(
      "import_supplier_required",
    );
    expect(await rejectionCode(previewImport(db, { ...base, options: { supplierId } }))).toBe(
      "import_vat_question_required",
    );
  });
});

describe("customers", () => {
  it("creates and updates customers, and protects the generic one", async () => {
    const [existing] = await db
      .select()
      .from(customers)
      .where(eq(customers.vatCondition, "vat_registered"))
      .orderBy(asc(customers.id))
      .limit(1);
    const newCuit = buildCuit("30", "71112223");
    const file = csv("clientes.csv", [
      "Razón social;CUIT o DNI;Condición de IVA;Teléfono;Lista de precios",
      `${existing!.legalName};${existing!.docNumber};Responsable inscripto;0249 400-0000;`,
      `Importadora Nueva SRL;${newCuit};RI;0249 411-1111;mayorista / constructores`,
      "Consumidor Final.;;;0249 422-2222;",
      "Cliente Sin Lista;20111111112;;;Lista Inexistente",
    ]);
    const before = await rowCounts();
    const { preview, result } = await runImport("customers", file);

    expect(preview.diff.summary).toMatchObject({ new: 1, changed: 1, error: 2 });
    const codes = preview.diff.rows.flatMap((row) => row.errors.map((error) => error.code));
    expect(codes).toContain("generic_customer_protected");
    expect(result.applied).toBe(2);

    const [updated] = await db.select().from(customers).where(eq(customers.id, existing!.id));
    expect(updated!.phone).toBe("0249 400-0000");
    const [created] = await db.select().from(customers).where(eq(customers.docNumber, newCuit));
    const [wholesale] = await db.select().from(priceLists).where(eq(priceLists.name, "Mayorista / Constructores"));
    expect(created).toMatchObject({
      legalName: "Importadora Nueva SRL",
      docType: "cuit",
      vatCondition: "vat_registered",
      priceListId: wholesale!.id,
    });
    const [generic] = await db
      .select()
      .from(customers)
      .where(eq(customers.legalName, "Consumidor Final"));
    expect(generic!.phone).toBeNull();

    expect((await rowCounts()).customers).toBe(before.customers + 1);

    // Same file again: nothing to do.
    const again = await runImport("customers", file);
    expect(again.result.applied).toBe(0);
  });
});

describe("opening balances", () => {
  let docs: string[];

  beforeAll(async () => {
    // Customers the template imports above did not give a balance or stockpile.
    const rows = await db
      .select({ docNumber: customers.docNumber })
      .from(customers)
      .innerJoin(accountBalances, eq(accountBalances.customerId, customers.id))
      .where(and(isNotNull(customers.docNumber), eq(accountBalances.balance, "0")))
      .orderBy(asc(customers.id))
      .limit(2);
    docs = rows.map((row) => row.docNumber!);
    expect(docs).toHaveLength(2);
  });

  async function balanceOf(docNumber: string) {
    const [row] = await db
      .select({ balance: accountBalances.balance })
      .from(customers)
      .innerJoin(accountBalances, eq(accountBalances.customerId, customers.id))
      .where(eq(customers.docNumber, docNumber));
    return row!.balance;
  }

  it("account balances: the view ends up with the file's values, one movement per change", async () => {
    const file = csv("saldos.csv", [
      "CUIT;Saldo",
      `${docs[0]};1.250,50`,
      `${docs[1]};(300,00)`,
      `${buildCuit("20", "99887766")};100`,
    ]);
    const before = await rowCounts();
    const { preview, result } = await runImport("opening_account_balances", file);
    expect(preview.diff.summary).toMatchObject({ new: 2, error: 1 });
    expect(result.movements).toBe(2);
    expect(await balanceOf(docs[0]!)).toBe("1250.50");
    expect(await balanceOf(docs[1]!)).toBe("-300.00");
    expect((await rowCounts()).accountMovements).toBe(before.accountMovements + 2);
    const movements = await db.select().from(accountMovements);
    expect(movements.every((movement) => movement.documentId === null)).toBe(true);

    // Same file: nothing; a new value: one compensating movement for the difference.
    expect((await runImport("opening_account_balances", file)).result.movements).toBe(0);
    const second = await runImport(
      "opening_account_balances",
      csv("saldos-2.csv", ["CUIT;Saldo", `${docs[0]};1000`]),
    );
    expect(second.result.movements).toBe(1);
    expect(await balanceOf(docs[0]!)).toBe("1000.00");
    expect((await rowCounts()).accountMovements).toBe(before.accountMovements + 3);
  });

  it("stock: the view ends up with the file's values (codes without case)", async () => {
    const cem1 = await articleByCode("CEM004");
    const cem3 = await articleByCode("CEM003");
    const file = csv("stock.csv", ["Código;Stock", "cem004;320", "Cem003;18,5", "NOEXISTE;1"]);
    const { preview, result } = await runImport("opening_stock", file);
    expect(preview.diff.summary).toMatchObject({ error: 1 });
    expect(result.movements).toBe(2);
    const stock = await db.select().from(currentStock);
    const of = (id: number) => stock.find((row) => row.articleId === id)!.quantity;
    expect(of(cem1.id)).toBe("320.000");
    expect(of(cem3.id)).toBe("18.500");
    const movements = await db.select().from(stockMovements).where(eq(stockMovements.articleId, cem3.id));
    expect(movements.every((movement) => movement.reason === "opening")).toBe(true);

    const again = await runImport("opening_stock", file);
    expect(again.result.movements).toBe(0);
  });

  it("stockpile: the pending view ends up with the file's values", async () => {
    const cem1 = await articleByCode("CEM004");
    const cem3 = await articleByCode("CEM003");
    const file = csv("acopios.csv", [
      "CUIT;Código;Pendiente",
      `${docs[0]};CEM004;200`,
      `${docs[0]};CEM003;12,5`,
    ]);
    const { result } = await runImport("opening_stockpile", file);
    expect(result.movements).toBe(2);
    const [customer] = await db.select().from(customers).where(eq(customers.docNumber, docs[0]!));
    const pending = await db
      .select()
      .from(pendingStockpile)
      .where(eq(pendingStockpile.customerId, customer!.id));
    const of = (id: number) => pending.find((row) => row.articleId === id)?.quantity;
    expect(of(cem1.id)).toBe("200.000");
    expect(of(cem3.id)).toBe("12.500");

    expect((await runImport("opening_stockpile", file)).result.movements).toBe(0);
    const lower = await runImport(
      "opening_stockpile",
      csv("acopios-2.csv", ["CUIT;Código;Pendiente", `${docs[0]};CEM004;150`]),
    );
    expect(lower.result.movements).toBe(1);
    const [after] = await db
      .select()
      .from(pendingStockpile)
      .where(and(eq(pendingStockpile.customerId, customer!.id), eq(pendingStockpile.articleId, cem1.id)));
    expect(after!.quantity).toBe("150.000");
    const movements = await db.select().from(stockpileMovements);
    expect(movements.every((movement) => movement.documentId === null)).toBe(true);
  });

  /** The audit row of the last import. */
  async function lastImportAudit() {
    const [row] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entity, IMPORT_AUDIT_ENTITY), eq(auditLog.action, "import")))
      .orderBy(desc(auditLog.id))
      .limit(1);
    return row!;
  }

  it("stock: a balance with real operations is not replaced unless asked, and the audit traces it", async () => {
    const article = await articleByCode("CEM005");
    const file = csv("stock-ops.csv", ["Código;Stock", "CEM005;100"]);
    const first = await runImport("opening_stock", file);
    expect(first.result.movements).toBe(1);
    const [opening] = await db
      .select()
      .from(stockMovements)
      .where(eq(stockMovements.articleId, article.id))
      .orderBy(desc(stockMovements.id))
      .limit(1);
    // "Who loaded this balance": the import's audit row lists the movement it inserted.
    expect((await lastImportAudit()).data).toMatchObject({
      kind: "opening_stock",
      movementTable: "stock_movements",
      movementIds: [opening!.id],
    });

    // A real operation after the initial load.
    await db.insert(stockMovements).values({ articleId: article.id, quantity: "-10", reason: "adjustment" });

    const before = await rowCounts();
    const again = await runImport("opening_stock", file);
    expect(again.preview.diff.summary).toMatchObject({ error: 1, withOperations: 1, new: 0, changed: 0 });
    expect(again.preview.diff.rows[0]!.errors[0]!.code).toBe("has_operations");
    expect(again.result.movements).toBe(0);
    expect(await rowCounts()).toEqual({ ...before, auditLog: before.auditLog + 1 });

    // With the explicit option the delta is written.
    const replaced = await runImport("opening_stock", file, { replaceBalancesWithOperations: true });
    expect(replaced.preview.diff.rows[0]).toMatchObject({ status: "changed", delta: "10.000" });
    expect(replaced.result.movements).toBe(1);
    const stock = await db.select().from(currentStock).where(eq(currentStock.articleId, article.id));
    expect(stock[0]!.quantity).toBe("100.000");
    expect((await lastImportAudit()).data).toMatchObject({
      replaceBalancesWithOperations: true,
      withOperations: 1,
    });
  });

  it("account balances: a movement with a document blocks the replacement", async () => {
    const [target] = await db
      .select({ id: customers.id, docNumber: customers.docNumber })
      .from(customers)
      .innerJoin(accountBalances, eq(accountBalances.customerId, customers.id))
      .where(and(isNotNull(customers.docNumber), eq(accountBalances.balance, "0")))
      .orderBy(asc(customers.id))
      .limit(1);
    const file = csv("saldos-ops.csv", ["CUIT;Saldo", `${target!.docNumber};800`]);
    expect((await runImport("opening_account_balances", file)).result.movements).toBe(1);

    const [document] = await db
      .insert(documents)
      .values({
        type: "quote",
        letter: "X",
        pointOfSale: 1,
        date: "2026-11-29",
        customerId: target!.id,
        userId: actor.userId,
      })
      .returning({ id: documents.id });
    await db.insert(accountMovements).values({ customerId: target!.id, amount: "200", documentId: document!.id });

    const before = await rowCounts();
    const again = await runImport("opening_account_balances", file);
    expect(again.preview.diff.rows[0]).toMatchObject({
      status: "error",
      current: "1000.00",
      target: "800.00",
      errors: [{ code: "has_operations" }],
    });
    expect(again.result.movements).toBe(0);
    expect(await rowCounts()).toEqual({ ...before, auditLog: before.auditLog + 1 });

    const replaced = await runImport("opening_account_balances", file, {
      replaceBalancesWithOperations: true,
    });
    expect(replaced.result.movements).toBe(1);
    expect(await balanceOf(target!.docNumber!)).toBe("800.00");
  });

  it("the override is part of the fingerprint", async () => {
    const { request, preview } = await prepare(
      "opening_stock",
      csv("stock-fp.csv", ["Código;Stock", "CEM005;100"]),
    );
    expect(
      await rejectionCode(
        applyImport(
          db,
          { ...request, options: { ...request.options, replaceBalancesWithOperations: true } },
          actor,
          { fingerprint: preview.fingerprint },
        ),
      ),
    ).toBe("import_preview_stale");
  });

  it("stockpile: invoices and deliveries count as operations; the override targets what can be withdrawn", async () => {
    const [target] = await db
      .select({ id: customers.id, docNumber: customers.docNumber })
      .from(customers)
      .where(
        and(
          isNotNull(customers.docNumber),
          eq(customers.vatCondition, "final_consumer"),
          eq(customers.active, true),
          sql`not exists (select 1 from ${stockpileMovements} m where m.customer_id = ${customers.id})`,
        ),
      )
      .orderBy(desc(customers.id))
      .limit(1);
    const article = await articleByCode("CEM006");
    const store = createInMemoryMockStore();
    const invoice = await issueInvoice(
      db,
      createMockAuthorizer({ store }),
      {
        customerId: target!.id,
        items: [{ articleId: article.id, quantity: "10", unitPrice: "100.00" }],
        paymentTerm: "account",
        isStockpile: true,
      },
      actor,
    );
    expect(invoice.status).toBe("authorized");
    await issueStockpileDelivery(db, { customerId: target!.id, items: [{ articleId: article.id, quantity: "4" }] }, actor);
    // A stockpile credit note waiting for its CAE reserves 2 of the 6 pending.
    const [line] = await db.select().from(documentItems).where(eq(documentItems.documentId, invoice.id));
    const credit = await issueCreditNote(
      db,
      createMockAuthorizer({ store, failure: { mode: "unavailable" } }),
      { invoiceId: invoice.id, selection: [{ originItemId: line!.id, quantity: "2" }] },
      actor,
    );
    expect(credit.status).toBe("pending_cae");

    const file = csv("acopios-ops.csv", ["CUIT;Código;Pendiente", `${target!.docNumber};${article.code};20`]);
    const before = await rowCounts();
    const again = await runImport("opening_stockpile", file);
    expect(again.preview.diff.rows[0]).toMatchObject({ status: "error", errors: [{ code: "has_operations" }] });
    expect(again.result.movements).toBe(0);
    expect(await rowCounts()).toEqual({ ...before, auditLog: before.auditLog + 1 });

    const replaced = await runImport("opening_stockpile", file, { replaceBalancesWithOperations: true });
    // Against what can be withdrawn now (6 pending − 2 reserved), not the pool.
    expect(replaced.preview.diff.rows[0]).toMatchObject({ status: "changed", delta: "16.000" });
    const pendingNow = async () => {
      const [row] = await db
        .select({ quantity: pendingStockpile.quantity })
        .from(pendingStockpile)
        .where(and(eq(pendingStockpile.customerId, target!.id), eq(pendingStockpile.articleId, article.id)));
      return row!.quantity;
    };
    expect(await pendingNow()).toBe("22.000");
    // When the credit note is authorized the customer is left with exactly what the file said.
    expect((await retryPendingInvoice(db, createMockAuthorizer({ store }), credit.id, actor)).status).toBe("authorized");
    expect(await pendingNow()).toBe("20.000");
  });
});

describe("names that collide after normalization", () => {
  it("suppliers 'Acme SA' / 'ACME SA': rows naming them are errors; re-import is a no-op", async () => {
    const [first, second] = await db
      .insert(suppliers)
      .values([{ legalName: "Acme SA" }, { legalName: "ACME SA" }])
      .returning({ id: suppliers.id });
    const article = await articleByCode("CEM006");
    await db.update(articles).set({ supplierId: second!.id }).where(eq(articles.id, article.id));

    const file = csv("articulos-acme.csv", [
      "Código;Descripción;Proveedor",
      "AMB-001;Artículo de Acme;acme sa",
      `${article.code};${article.description};`,
    ]);
    const before = await rowCounts();
    const { preview } = await runImport("articles", file);
    expect(preview.diff.rows.map((row) => row.status)).toEqual(["error", "unchanged"]);
    expect(preview.diff.rows[0]!.errors[0]).toMatchObject({
      code: "ambiguous_supplier",
      params: { names: "Acme SA, ACME SA" },
    });
    expect(preview.diff.summary.newSuppliers).toEqual([]);
    expect(await rowCounts()).toEqual({ ...before, auditLog: before.auditLog + 1 });
    // The article keeps the supplier it had (never resolved back by name).
    expect((await articleByCode("CEM006")).supplierId).toBe(second!.id);

    const again = await runImport("articles", file);
    expect(again.result.applied).toBe(0);
    expect(await rowCounts()).toEqual({ ...before, auditLog: before.auditLog + 2 });
    expect(first!.id).not.toBe(second!.id);
  });

  it("price lists 'Contado' / 'CONTADO': the customer row is an error", async () => {
    await db.insert(priceLists).values({ name: "CONTADO", type: "fixed" });
    const [customer] = await db
      .select()
      .from(customers)
      .where(isNotNull(customers.docNumber))
      .orderBy(asc(customers.id))
      .limit(1);
    const file = csv("clientes-contado.csv", [
      "Razón social;CUIT o DNI;Lista de precios",
      `${customer!.legalName};${customer!.docNumber};contado`,
    ]);
    const before = await rowCounts();
    const { preview } = await runImport("customers", file);
    expect(preview.diff.rows[0]).toMatchObject({
      status: "error",
      errors: [{ code: "ambiguous_price_list", params: { names: "Contado, CONTADO" } }],
    });
    await runImport("customers", file);
    expect(await rowCounts()).toEqual({ ...before, auditLog: before.auditLog + 2 });
    const [after] = await db.select().from(customers).where(eq(customers.id, customer!.id));
    expect(after!.priceListId).toBe(customer!.priceListId);
  });

  it("a new supplier close to an existing one warns", async () => {
    const { preview } = await prepare(
      "articles",
      csv("articulos-similar.csv", ["Código;Descripción;Proveedor", "SIM-001;Parecido;ACME S.R.L."]),
    );
    expect(preview.diff.rows[0]).toMatchObject({
      status: "new",
      warnings: [{ code: "similar_name_exists", params: { name: "ACME S.R.L." } }],
    });
    expect(preview.diff.summary.similarNames).toEqual([
      { field: "supplier", name: "ACME S.R.L.", existing: ["Acme SA", "ACME SA"] },
    ]);
  });
});

describe("translateImportWriteError", () => {
  const violation = (detail?: string) =>
    Object.assign(new Error("duplicate key"), {
      code: "23505",
      constraint: "articles_code_lower_unique",
      detail,
    });

  it("turns the article code index violation into article_code_taken", () => {
    const translated = translateImportWriteError(
      new Error("query failed", { cause: violation("Key (lower(code))=(imp-001) already exists.") }),
    );
    expect(translated).toBeInstanceOf(DomainError);
    expect(translated).toMatchObject({ code: "article_code_taken", params: { code: "imp-001" } });
    expect(translateImportWriteError(violation(), ["A1", "A2"])).toMatchObject({
      code: "article_code_taken",
      params: { code: "A1, A2" },
    });
  });

  it("returns any other error as is", () => {
    const other = Object.assign(new Error("dup"), { code: "23505", constraint: "users_email_unique" });
    expect(translateImportWriteError(other)).toBe(other);
    const boom = new Error("boom");
    expect(translateImportWriteError(boom)).toBe(boom);
  });
});
