import { describe, expect, it } from "vitest";

import {
  type ExistingArticle,
  type ExistingCustomer,
  type ImportExistingByKind,
  computeDiff,
} from "./diff";
import { normalizeRows } from "./normalize";
import { textSheet } from "./test-fixtures";

function article(overrides: Partial<ExistingArticle> & Pick<ExistingArticle, "id" | "code">): ExistingArticle {
  return {
    description: `Artículo ${overrides.code}`,
    category: null,
    unit: "u",
    supplierId: null,
    supplier: null,
    supplierCode: null,
    vatRate: "21.00",
    cost: "100.00",
    ...overrides,
  };
}

function statuses(diff: { rows: readonly { status: string }[] }): string[] {
  return diff.rows.map((row) => row.status);
}

describe("computeDiff: articles", () => {
  const mapping = { code: 0, description: 1, category: 2, unit: 3, supplier: 4, vat_rate: 5, cost: 6 };
  const sheet = textSheet([
    ["CEM001", "Cemento x 50 kg", "cementos", "bolsa", "Materiales SA", "21", "110,00"],
    ["ARE001", "Arena fina", "Áridos", "m3", "", "", "200,00"],
    ["NUE001", "Artículo nuevo", "Pinturas", "", "Pinturas SRL", "", ""],
    ["", "Sin código", "", "", "", "", ""],
  ]);
  const existing: ImportExistingByKind["articles"] = {
    articles: [
      article({
        id: 1,
        code: "CEM001",
        description: "Cemento x 50 kg",
        category: "Cementos",
        unit: "bag",
        supplier: "Materiales SA",
        cost: "100.00",
      }),
      article({ id: 2, code: "ARE001", description: "Arena fina", category: "Áridos", unit: "m3", cost: "200.00" }),
    ],
    categories: ["Cementos", "Áridos"],
    suppliers: ["Materiales SA"],
  };

  it("classifies new, changed, unchanged and error rows", () => {
    const diff = computeDiff("articles", normalizeRows("articles", sheet, mapping).rows, existing);

    expect(statuses(diff)).toEqual(["changed", "unchanged", "new", "error"]);
    // "cementos" is the existing category "Cementos": only the cost changes.
    expect(diff.rows[0]).toMatchObject({
      articleId: 1,
      changes: [{ field: "cost", old: "100.00", new: "110.00" }],
      costChangePct: "10.00",
    });
    expect(diff.rows[2]).toMatchObject({
      articleId: null,
      after: {
        code: "NUE001",
        description: "Artículo nuevo",
        category: "Pinturas",
        unit: "u",
        supplier: "Pinturas SRL",
        supplierCode: null,
        vatRate: "21",
        cost: "0.00",
      },
    });
    expect(diff.rows[3]).toMatchObject({ after: null, errors: [{ code: "required", field: "code" }] });
    expect(diff.summary).toMatchObject({
      total: 4,
      new: 1,
      changed: 1,
      unchanged: 1,
      error: 1,
      unmatched: 0,
      averageCostChangePct: "10.00",
      newCategories: ["Pinturas"],
      newSuppliers: ["Pinturas SRL"],
    });
  });

  it("leaves alone what the file does not bring", () => {
    const rows = normalizeRows("articles", textSheet([["CEM001", "Cemento Portland x 50 kg"]]), {
      code: 0,
      description: 1,
    }).rows;
    const diff = computeDiff("articles", rows, existing);
    expect(diff.rows[0]).toMatchObject({
      status: "changed",
      changes: [{ field: "description", old: "Cemento x 50 kg", new: "Cemento Portland x 50 kg" }],
      after: { category: "Cementos", unit: "bag", supplier: "Materiales SA", cost: "100.00" },
      costChangePct: null,
    });
  });

  it("takes the VAT out of VAT-included costs with the rate of each article", () => {
    const rows = normalizeRows(
      "articles",
      textSheet([
        ["A21", "Con 21", "", "121,00"],
        ["A105", "Con 10,5", "", "110,50"],
        ["NEW", "Nuevo con 10,5", "10,5", "221,00"],
        ["A21B", "Redondeo", "", "100,00"],
      ]),
      { code: 0, description: 1, vat_rate: 2, cost: 3 },
      { costsIncludeVat: true },
    ).rows;
    const diff = computeDiff("articles", rows, {
      articles: [
        article({ id: 1, code: "A21", description: "Con 21", cost: "100.00" }),
        article({ id: 2, code: "A105", description: "Con 10,5", vatRate: "10.50", cost: "90.00" }),
        article({ id: 3, code: "A21B", description: "Redondeo", cost: "82.64" }),
      ],
      categories: [],
      suppliers: [],
    });

    expect(statuses(diff)).toEqual(["unchanged", "changed", "new", "unchanged"]);
    expect(diff.rows[1]?.after?.cost).toBe("100.00");
    expect(diff.rows[2]?.after).toMatchObject({ vatRate: "10.5", cost: "200.00" });
    // 100 / 1.21 = 82.6446... -> 82.64
    expect(diff.rows[3]?.after?.cost).toBe("82.64");
  });

  it("importing the same file again leaves everything unchanged", () => {
    const first = computeDiff("articles", normalizeRows("articles", sheet, mapping).rows, existing);

    // What the importer would have written after applying the first diff.
    const applied = first.rows.flatMap((row, index) =>
      row.after === null
        ? []
        : [
            article({
              ...row.after,
              id: row.articleId ?? 100 + index,
              vatRate: `${row.after.vatRate}.00`.replace(".5.00", ".50"),
            }),
          ],
    );
    const second = computeDiff("articles", normalizeRows("articles", sheet, mapping).rows, {
      articles: applied,
      categories: [...existing.categories, ...first.summary.newCategories],
      suppliers: [...existing.suppliers, ...first.summary.newSuppliers],
    });

    expect(statuses(second)).toEqual(["unchanged", "unchanged", "unchanged", "error"]);
    expect(second.summary).toMatchObject({ new: 0, changed: 0, newCategories: [], newSuppliers: [] });
  });
});

describe("computeDiff: supplier price list", () => {
  const articles = [
    article({ id: 1, code: "HIE006", supplierId: 7, supplierCode: "AC-06", cost: "5000.00" }),
    article({ id: 2, code: "HIE008", supplierId: 7, supplierCode: "AC-08", cost: "8000.00" }),
    article({ id: 3, code: "HIE010", supplierId: 7, supplierCode: "AC-10", cost: "12000.00" }),
    article({ id: 4, code: "HIE012", supplierId: 7, supplierCode: "AC-12", cost: "0.00" }),
    // Another supplier uses the same code for something else.
    article({ id: 5, code: "CEM001", supplierId: 9, supplierCode: "AC-06", cost: "9000.00" }),
    article({ id: 6, code: "ARE001", supplierId: null, supplierCode: null, cost: "30000.00" }),
  ];
  const existing = { supplierId: 7, articles };
  const mapping = { supplier_code: 0, code: 1, description: 2, cost: 3 };
  const sheet = textSheet([
    ["ac-06", "", "Hierro 6", "5.500,00"],
    ["AC-08", "", "Hierro 8", "8.000,00"],
    ["XX-99", "ARE001", "Arena", "33.000,00"],
    ["ZZ-01", "", "No lo vendemos", "10,00"],
    ["AC-12", "", "Hierro 12", "15.000,00"],
    ["OTRO", "HIE006", "Hierro 6 repetido por código", "1,00"],
    ["AC-77", "", "Sin precio", "s/stock"],
  ]);

  it("matches by supplier code within the supplier first, then by our code", () => {
    const diff = computeDiff(
      "supplier_price_list",
      normalizeRows("supplier_price_list", sheet, mapping).rows,
      existing,
    );

    expect(statuses(diff)).toEqual([
      "changed",
      "unchanged",
      "changed",
      "unmatched",
      "changed",
      "error",
      "error",
    ]);
    expect(diff.rows[0]).toMatchObject({
      articleId: 1,
      articleCode: "HIE006",
      matchedBy: "supplier_code",
      oldCost: "5000.00",
      newCost: "5500.00",
      costChangePct: "10.00",
      changes: [{ field: "cost", old: "5000.00", new: "5500.00" }],
    });
    expect(diff.rows[1]).toMatchObject({ articleId: 2, costChangePct: null, changes: [] });
    expect(diff.rows[2]).toMatchObject({ articleId: 6, matchedBy: "code", costChangePct: "10.00" });
    expect(diff.rows[3]).toMatchObject({ articleId: null, matchedBy: null, errors: [] });
    // Old cost 0: there is no percentage.
    expect(diff.rows[4]).toMatchObject({ articleId: 4, newCost: "15000.00", costChangePct: null });
    expect(diff.rows[5]).toMatchObject({
      articleId: 1,
      errors: [{ code: "duplicate_in_file", params: { row: 2 } }],
    });
    expect(diff.rows[6]?.errors[0]).toMatchObject({ code: "invalid_number", field: "cost" });

    expect(diff.summary).toMatchObject({
      total: 7,
      new: 0,
      changed: 3,
      unchanged: 1,
      unmatched: 1,
      error: 2,
      averageCostChangePct: "10.00",
      missingFromFile: [
        { articleId: 3, code: "HIE010", description: "Artículo HIE010", supplierCode: "AC-10" },
      ],
    });
  });

  it("takes the VAT out with the rate of the matched article", () => {
    const rows = normalizeRows(
      "supplier_price_list",
      textSheet([
        ["AC-06", "6.050,00"],
        ["AC-08", "8.840,00"],
      ]),
      { supplier_code: 0, cost: 1 },
      { costsIncludeVat: true },
    ).rows;
    const diff = computeDiff("supplier_price_list", rows, {
      supplierId: 7,
      articles: [
        article({ id: 1, code: "HIE006", supplierId: 7, supplierCode: "AC-06", cost: "5000.00" }),
        article({ id: 2, code: "HIE008", supplierId: 7, supplierCode: "AC-08", vatRate: "10.50", cost: "8000.00" }),
      ],
    });
    expect(diff.rows.map((row) => row.newCost)).toEqual(["5000.00", "8000.00"]);
    expect(statuses(diff)).toEqual(["unchanged", "unchanged"]);
  });

  it("importing the same list again leaves everything unchanged", () => {
    const rows = normalizeRows("supplier_price_list", sheet, mapping).rows;
    const first = computeDiff("supplier_price_list", rows, existing);
    const costs = new Map(
      first.rows.flatMap((row) =>
        row.status === "changed" && row.articleId !== null && row.newCost !== null
          ? [[row.articleId, row.newCost] as const]
          : [],
      ),
    );
    const second = computeDiff("supplier_price_list", rows, {
      supplierId: 7,
      articles: articles.map((item) => ({ ...item, cost: costs.get(item.id) ?? item.cost })),
    });

    expect(statuses(second)).toEqual([
      "unchanged",
      "unchanged",
      "unchanged",
      "unmatched",
      "unchanged",
      "error",
      "error",
    ]);
    expect(second.summary).toMatchObject({ changed: 0, averageCostChangePct: null });
  });
});

describe("computeDiff: customers", () => {
  const customer = (
    overrides: Partial<ExistingCustomer> & Pick<ExistingCustomer, "id" | "legalName">,
  ): ExistingCustomer => ({
    docType: null,
    docNumber: null,
    vatCondition: "final_consumer",
    address: null,
    phone: null,
    email: null,
    priceList: null,
    ...overrides,
  });
  const mapping = { legal_name: 0, doc_number: 1, vat_condition: 2, phone: 3, price_list: 4 };
  const sheet = textSheet([
    ["Construcciones del Sur SRL", "30-71234567-1", "RI", "249 4000000", "mayorista"],
    ["Pérez, Juan Carlos", "20-28456123-7", "Monotributo", "", ""],
    ["Gómez, María", "31222333", "", "", ""],
    ["Vecino sin documento", "", "", "", ""],
    ["Empresa nueva sin condición", "30-70998877-4", "", "", ""],
    ["Lista rara", "20-25111222-4", "CF", "", "Lista que no existe"],
    ["RI sin CUIT", "", "RI", "", ""],
    ["Repetido en la base", "27-31222333-9", "CF", "", ""],
  ]);
  const existing: ImportExistingByKind["customers"] = {
    customers: [
      customer({
        id: 1,
        legalName: "Construcciones del Sur SRL",
        docType: "cuit",
        docNumber: "30712345671",
        vatCondition: "vat_registered",
        phone: "249 4123456",
      }),
      customer({
        id: 2,
        legalName: "Pérez, Juan Carlos",
        docType: "cuit",
        docNumber: "20284561237",
        vatCondition: "monotax",
        address: "Pinto 845",
      }),
      customer({ id: 3, legalName: "Uno", docType: "cuit", docNumber: "27312223339" }),
      customer({ id: 4, legalName: "Otro", docType: "cuit", docNumber: "27312223339" }),
    ],
    priceLists: ["Contado", "Mayorista"],
  };

  it("matches by document and validates against the existing data", () => {
    const diff = computeDiff("customers", normalizeRows("customers", sheet, mapping).rows, existing);

    expect(statuses(diff)).toEqual([
      "changed",
      "unchanged",
      "new",
      "new",
      "error",
      "error",
      "error",
      "error",
    ]);
    expect(diff.rows[0]).toMatchObject({
      customerId: 1,
      changes: [
        { field: "phone", old: "249 4123456", new: "249 4000000" },
        { field: "price_list", old: null, new: "Mayorista" },
      ],
    });
    // The address is not in the file: it stays.
    expect(diff.rows[1]?.after?.address).toBe("Pinto 845");
    expect(diff.rows[2]?.after).toMatchObject({
      docType: "dni",
      docNumber: "31222333",
      vatCondition: "final_consumer",
      priceList: null,
    });
    expect(diff.rows.slice(4).map((row) => row.errors[0]?.code)).toEqual([
      "vat_condition_required",
      "price_list_not_found",
      "cuit_required",
      "ambiguous_customer",
    ]);
  });

  it("importing the same file again leaves everything unchanged", () => {
    const rows = normalizeRows("customers", sheet, mapping).rows;
    const first = computeDiff("customers", rows, existing);
    const applied = first.rows.flatMap((row, index) =>
      row.after === null ? [] : [{ ...row.after, id: row.customerId ?? 100 + index }],
    );
    const untouched = existing.customers.filter(
      (item) => !applied.some((saved) => saved.id === item.id),
    );
    const second = computeDiff("customers", rows, { ...existing, customers: [...untouched, ...applied] });

    expect(statuses(second).slice(0, 4)).toEqual(["unchanged", "unchanged", "unchanged", "unchanged"]);
    expect(second.summary).toMatchObject({ new: 0, changed: 0 });
  });
});

describe("computeDiff: opening balances", () => {
  it("account balances: the movement is the difference with the current balance", () => {
    const rows = normalizeRows(
      "opening_account_balances",
      textSheet([
        ["30-71234567-1", "1.250.300,50"],
        ["20-28456123-7", "-45.000,00"],
        ["31222333", "500,00"],
        ["20-25111222-4", "10,00"],
        ["27-31222333-9", "0"],
      ]),
      { doc_number: 0, amount: 1 },
    ).rows;
    const diff = computeDiff("opening_account_balances", rows, {
      customers: [
        { id: 1, docNumber: "30712345671", balance: "0.00" },
        { id: 2, docNumber: "20284561237", balance: "-45000.00" },
        { id: 3, docNumber: "31222333", balance: "200.00" },
        { id: 5, docNumber: "27312223339", balance: "0.00" },
        { id: 6, docNumber: null, balance: "0.00" },
      ],
    });

    expect(statuses(diff)).toEqual(["new", "unchanged", "changed", "error", "unchanged"]);
    expect(diff.rows[0]).toMatchObject({
      customerId: 1,
      current: "0.00",
      target: "1250300.50",
      delta: "1250300.50",
    });
    expect(diff.rows[2]).toMatchObject({ customerId: 3, current: "200.00", delta: "300.00" });
    expect(diff.rows[3]).toMatchObject({
      customerId: null,
      delta: null,
      errors: [{ code: "customer_not_found", field: "doc_number" }],
    });
  });

  it("stock: re-importing after applying the movements changes nothing", () => {
    const rows = normalizeRows(
      "opening_stock",
      textSheet([
        ["CEM001", "320"],
        ["ARE001", "18,5"],
        ["NOEXISTE", "1"],
      ]),
      { code: 0, quantity: 1 },
    ).rows;
    const stock = [
      { id: 1, code: "CEM001", stock: "0.000" },
      { id: 2, code: "ARE001", stock: "20.000" },
    ];
    const first = computeDiff("opening_stock", rows, { articles: stock });

    expect(statuses(first)).toEqual(["new", "changed", "error"]);
    expect(first.rows[1]).toMatchObject({
      articleId: 2,
      current: "20.000",
      target: "18.500",
      delta: "-1.500",
    });
    expect(first.rows[2]?.errors[0]).toMatchObject({ code: "article_not_found", field: "code" });

    const applied = stock.map((item) => {
      const row = first.rows.find((candidate) => candidate.articleId === item.id);
      return { ...item, stock: row?.target ?? item.stock };
    });
    const second = computeDiff("opening_stock", rows, { articles: applied });
    expect(statuses(second)).toEqual(["unchanged", "unchanged", "error"]);
  });

  it("stockpile: pending quantity by customer and article", () => {
    const rows = normalizeRows(
      "opening_stockpile",
      textSheet([
        ["30-71234567-1", "CEM001", "200"],
        ["30-71234567-1", "ARE001", "12,5"],
        ["20-28456123-7", "CEM001", "50"],
        ["20-25111222-4", "NOEXISTE", "1"],
      ]),
      { doc_number: 0, code: 1, quantity: 2 },
    ).rows;
    const diff = computeDiff("opening_stockpile", rows, {
      customers: [
        { id: 1, docNumber: "30712345671" },
        { id: 2, docNumber: "20284561237" },
      ],
      articles: [
        { id: 10, code: "CEM001" },
        { id: 11, code: "ARE001" },
      ],
      pending: [
        { customerId: 1, articleId: 11, quantity: "12.500" },
        { customerId: 2, articleId: 10, quantity: "80.000" },
      ],
    });

    expect(statuses(diff)).toEqual(["new", "unchanged", "changed", "error"]);
    expect(diff.rows[0]).toMatchObject({ customerId: 1, articleId: 10, delta: "200.000" });
    expect(diff.rows[2]).toMatchObject({ customerId: 2, articleId: 10, delta: "-30.000" });
    expect(diff.rows[3]?.errors.map((error) => error.code)).toEqual([
      "customer_not_found",
      "article_not_found",
    ]);
  });
});

describe("computeDiff: review fixes", () => {
  it("article codes compare without case: an existing CEM001 is the file's cem001", () => {
    const existing: ImportExistingByKind["articles"] = {
      articles: [
        article({ id: 1, code: "CEM001", description: "Cemento", supplierCode: "MC-10", cost: "100.00" }),
      ],
      categories: [],
      suppliers: [],
    };
    const rows = normalizeRows(
      "articles",
      textSheet([[" cem001", "Cemento", "mc-10", "100,00"]]),
      { code: 0, description: 1, supplier_code: 2, cost: 3 },
    ).rows;
    const diff = computeDiff("articles", rows, existing);
    expect(diff.rows[0]).toMatchObject({
      status: "unchanged",
      articleId: 1,
      after: { code: "CEM001", supplierCode: "MC-10" },
    });

    const changed = computeDiff(
      "articles",
      normalizeRows("articles", textSheet([["cem001", "Cemento", "", "110,00"]]), {
        code: 0,
        description: 1,
        supplier_code: 2,
        cost: 3,
      }).rows,
      existing,
    );
    expect(changed.rows[0]).toMatchObject({ status: "changed", articleId: 1 });
    expect(changed.summary.new).toBe(0);
  });

  it("two existing articles that differ only in case make the code ambiguous", () => {
    const diff = computeDiff(
      "articles",
      normalizeRows("articles", textSheet([["Cem001", "Cemento"]]), { code: 0, description: 1 }).rows,
      {
        articles: [article({ id: 1, code: "CEM001" }), article({ id: 2, code: "cem001" })],
        categories: [],
        suppliers: [],
      },
    );
    expect(diff.rows[0]).toMatchObject({
      status: "error",
      errors: [{ code: "ambiguous_article", field: "code", params: { codes: "CEM001, cem001" } }],
    });
  });

  it("supplier list: a supplier code two articles share is ambiguous", () => {
    const diff = computeDiff(
      "supplier_price_list",
      normalizeRows("supplier_price_list", textSheet([["AC-06", "10,00"]]), {
        supplier_code: 0,
        cost: 1,
      }).rows,
      {
        supplierId: 7,
        articles: [
          article({ id: 1, code: "HIE006", supplierId: 7, supplierCode: "AC-06" }),
          article({ id: 2, code: "HIE006B", supplierId: 7, supplierCode: "ac-06 " }),
        ],
      },
    );
    expect(diff.rows[0]).toMatchObject({
      status: "error",
      articleId: null,
      errors: [
        { code: "ambiguous_article", field: "supplier_code", params: { codes: "HIE006, HIE006B" } },
      ],
    });
  });

  it("supplier list: matching by our code an article of another supplier warns", () => {
    const diff = computeDiff(
      "supplier_price_list",
      normalizeRows(
        "supplier_price_list",
        textSheet([
          ["ZZ-1", "cem001", "110,00"],
          ["ZZ-2", "ARE001", "33,00"],
        ]),
        { supplier_code: 0, code: 1, cost: 2 },
      ).rows,
      {
        supplierId: 7,
        articles: [
          article({ id: 1, code: "CEM001", supplierId: 9, supplier: "Otro SA", supplierCode: "X" }),
          article({ id: 2, code: "ARE001", supplierId: null }),
        ],
      },
    );
    expect(diff.rows[0]).toMatchObject({
      status: "changed",
      articleId: 1,
      matchedBy: "code",
      warnings: [
        { code: "article_of_other_supplier", params: { code: "CEM001", supplier: "Otro SA" } },
      ],
    });
    // An article without supplier is not "of another supplier".
    expect(diff.rows[1]).toMatchObject({ articleId: 2, warnings: [] });
    expect(diff.summary.withWarnings).toBe(1);
  });

  it("customers: a document row next to a same-name customer without document warns", () => {
    const diff = computeDiff(
      "customers",
      normalizeRows(
        "customers",
        textSheet([
          ["Pérez Juan", "20-28456123-7", "CF"],
          ["Gómez María", "31222333", ""],
        ]),
        { legal_name: 0, doc_number: 1, vat_condition: 2 },
      ).rows,
      {
        customers: [
          {
            id: 1,
            legalName: "PEREZ, Juan",
            docType: null,
            docNumber: null,
            vatCondition: "final_consumer",
            address: null,
            phone: null,
            email: null,
            priceList: null,
          },
        ],
        priceLists: [],
      },
    );
    expect(diff.rows[0]).toMatchObject({
      status: "new",
      customerId: null,
      warnings: [{ code: "possible_duplicate_customer", params: { name: "PEREZ, Juan" } }],
    });
    expect(diff.rows[1]).toMatchObject({ status: "new", warnings: [] });
  });

  it("opening stock finds the article without case", () => {
    const diff = computeDiff(
      "opening_stock",
      normalizeRows("opening_stock", textSheet([["cem001", "10"]]), { code: 0, quantity: 1 }).rows,
      { articles: [{ id: 1, code: "CEM001", stock: "4.000" }] },
    );
    expect(diff.rows[0]).toMatchObject({ status: "changed", articleId: 1, delta: "6.000" });
  });
});