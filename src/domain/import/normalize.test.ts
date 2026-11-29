import { describe, expect, it } from "vitest";

import { es } from "@/i18n/es";

import { suggestMapping } from "./mapping";
import { type NormalizeResult, normalizeRows } from "./normalize";
import { parseFile } from "./parse-file";
import { csvBytes, customXlsxBytes, textSheet, xlsxBytes } from "./test-fixtures";
import {
  IMPORT_ERROR_CODES,
  IMPORT_ROW_ERROR_CODES,
  IMPORT_ROW_WARNING_CODES,
  type ImportKind,
} from "./types";

function records<K extends ImportKind>(result: NormalizeResult<K>) {
  return result.rows.map((row) => (row.ok ? row.record : null));
}

function errorsOf<K extends ImportKind>(result: NormalizeResult<K>) {
  return result.rows.map((row) =>
    row.ok ? [] : row.errors.map((error) => `${error.field ?? "row"}:${error.code}`),
  );
}

describe("normalizeRows: articles", () => {
  const mapping = {
    code: 0,
    description: 1,
    category: 2,
    unit: 3,
    supplier: 4,
    supplier_code: 5,
    vat_rate: 6,
    cost: 7,
  };

  it("types a full row and accepts Spanish variants of unit and VAT rate", () => {
    const result = normalizeRows(
      "articles",
      textSheet([
        ["CEM001", "  Cemento  x 50 kg ", "Cementos", "Bolsa", "Materiales SA", "MC-1", "21%", "9.850,50"],
        ["ARE001", "Arena fina", "", "m³", "", "", "10,5", "32400"],
        ["HIE008", "Hierro 8", "", "BARRAS", "", "", "", ""],
        ["PIN001", "Látex 20 l", "", "Lts.", "", "", "21,00", "1,5"],
      ]),
      mapping,
    );

    expect(result.needsDecimalSeparator).toEqual([]);
    expect(result.numericColumns).toEqual([
      { field: "cost", detected: ",", used: ",", ambiguous: false },
    ]);
    expect(records(result)).toEqual([
      {
        code: "CEM001",
        description: "Cemento x 50 kg",
        category: "Cementos",
        unit: "bag",
        supplier: "Materiales SA",
        supplierCode: "MC-1",
        vatRate: "21",
        cost: "9850.50",
        costIncludesVat: false,
      },
      {
        code: "ARE001",
        description: "Arena fina",
        category: null,
        unit: "m3",
        supplier: null,
        supplierCode: null,
        vatRate: "10.5",
        cost: "32400.00",
        costIncludesVat: false,
      },
      {
        code: "HIE008",
        description: "Hierro 8",
        category: null,
        unit: "bar",
        supplier: null,
        supplierCode: null,
        vatRate: null,
        cost: null,
        costIncludesVat: false,
      },
      expect.objectContaining({ code: "PIN001", unit: "l", vatRate: "21", cost: "1.50" }),
    ]);
  });

  it("reports every error of a row with its field", () => {
    const result = normalizeRows(
      "articles",
      textSheet([
        ["", "Sin código", "", "", "", "", "", "10,5"],
        ["A1", "", "", "tambor", "", "", "15", "abc"],
        ["A2", "Negativo", "", "", "", "", "", "-5,5"],
        ["A3", "Bien", "", "kg", "", "", "", "7,25"],
      ]),
      mapping,
    );

    expect(errorsOf(result)).toEqual([
      ["code:required"],
      ["description:required", "unit:invalid_unit", "vat_rate:unsupported_vat_rate", "cost:invalid_number"],
      ["cost:negative_not_allowed"],
      [],
    ]);
    expect(result.rows.map((row) => row.rowNumber)).toEqual([2, 3, 4, 5]);
  });

  it("flags duplicated codes on the later rows", () => {
    const result = normalizeRows(
      "articles",
      textSheet([
        ["A1", "Uno"],
        ["A2", "Dos"],
        ["A1", "Uno otra vez"],
        ["A1", "Y otra"],
      ]),
      { code: 0, description: 1 },
    );

    expect(errorsOf(result)).toEqual([[], [], ["row:duplicate_in_file"], ["row:duplicate_in_file"]]);
    const third = result.rows[2]!;
    expect(!third.ok && third.errors[0]?.params).toEqual({ row: 2 });
  });

  it("skips empty rows and keeps the file row numbers", () => {
    const result = normalizeRows(
      "articles",
      { rows: [["A1", "Uno"], ["", ""], ["A2", "Dos"]], rowNumbers: [5, 6, 7] },
      { code: 0, description: 1 },
    );
    expect(result.skippedRows).toBe(1);
    expect(result.rows.map((row) => row.rowNumber)).toEqual([5, 7]);
  });

  it("rounds a cost with more than 2 decimals and flags it instead of rejecting it", () => {
    const result = normalizeRows("articles", textSheet([["A1", "Uno", "39,16275"]]), {
      code: 0,
      description: 1,
      cost: 2,
    });
    const row = result.rows[0]!;
    expect(row.ok && row.record.cost).toBe("39.16");
    expect(row.ok && row.warnings).toEqual([
      { code: "cost_rounded", field: "cost", params: { from: "39,16275", to: "39,16" } },
    ]);
  });

  it("keeps VAT-included costs exact for computeDiff", () => {
    // Not rounded here: computeDiff divides by (1 + rate) first and rounds the net once with
    // roundUnitPrice (DECISIONES 33). Rounding the gross too would round twice.
    // "1.210,005" proves the comma is the decimal mark ("121,005" alone would be ambiguous).
    const result = normalizeRows(
      "articles",
      textSheet([["A1", "Uno", "1.210,005"]]),
      { code: 0, description: 1, cost: 2 },
      { costsIncludeVat: true },
    );
    const row = result.rows[0]!;
    expect(row.ok && row.record).toMatchObject({ cost: "1210.005", costIncludesVat: true });
    expect(row.ok && row.warnings).toEqual([]);
  });

  it("asks for the separator of a lone '121,005' instead of guessing", () => {
    const sheet = textSheet([["A1", "Uno", "121,005"]]);
    const mapping = { code: 0, description: 1, cost: 2 };
    const undecided = normalizeRows("articles", sheet, mapping, { costsIncludeVat: true });
    expect(undecided.needsDecimalSeparator).toEqual(["cost"]);
    expect(errorsOf(undecided)).toEqual([["cost:ambiguous_decimal_separator"]]);

    const decided = normalizeRows("articles", sheet, mapping, {
      costsIncludeVat: true,
      decimalSeparators: { cost: "," },
    });
    const row = decided.rows[0]!;
    expect(row.ok && row.record).toMatchObject({ cost: "121.005", costIncludesVat: true });
  });

  it("rejects an invalid mapping", () => {
    expect(() => normalizeRows("articles", textSheet([]), { code: 0 })).toThrowError(
      expect.objectContaining({ code: "invalid_mapping" }),
    );
  });
});

describe("normalizeRows: decimal separator per column (DECISIONES 31)", () => {
  const mapping = { supplier_code: 0, cost: 1 };

  it("reads dot decimals with three places as decimals when the column proves it", () => {
    // "1.250" alone would read as 1250 with the es-AR heuristic; "0.75" proves the dot is decimal.
    const result = normalizeRows(
      "supplier_price_list",
      textSheet([
        ["A", "1.250"],
        ["B", "0.75"],
        ["C", "1,234.5"],
      ]),
      mapping,
    );
    expect(result.numericColumns[0]).toMatchObject({ detected: ".", used: "." });
    expect(records(result).map((record) => record?.cost)).toEqual(["1.25", "0.75", "1234.50"]);
  });

  it("reads the same text as thousands when the column uses decimal commas", () => {
    const result = normalizeRows(
      "supplier_price_list",
      textSheet([
        ["A", "1.250"],
        ["B", "0,75"],
        ["C", "$ 1.234,56"],
      ]),
      mapping,
    );
    expect(records(result).map((record) => record?.cost)).toEqual(["1250.00", "0.75", "1234.56"]);
  });

  it("does not guess an ambiguous column: asks for the separator", () => {
    const sheet = textSheet([
      ["A", "1.250"],
      ["B", "12.500"],
      ["C", "800"],
    ]);

    const undecided = normalizeRows("supplier_price_list", sheet, mapping);
    expect(undecided.needsDecimalSeparator).toEqual(["cost"]);
    expect(undecided.numericColumns[0]).toEqual({
      field: "cost",
      detected: null,
      used: null,
      ambiguous: true,
    });
    expect(errorsOf(undecided)).toEqual([
      ["cost:ambiguous_decimal_separator"],
      ["cost:ambiguous_decimal_separator"],
      [],
    ]);

    const withComma = normalizeRows("supplier_price_list", sheet, mapping, {
      decimalSeparators: { cost: "," },
    });
    expect(withComma.needsDecimalSeparator).toEqual([]);
    expect(records(withComma).map((record) => record?.cost)).toEqual([
      "1250.00",
      "12500.00",
      "800.00",
    ]);

    const withDot = normalizeRows("supplier_price_list", sheet, mapping, {
      decimalSeparators: { cost: "." },
    });
    expect(records(withDot).map((record) => record?.cost)).toEqual(["1.25", "12.50", "800.00"]);
  });

  it("a column that mixes both styles is ambiguous too", () => {
    const result = normalizeRows(
      "supplier_price_list",
      textSheet([
        ["A", "10,5"],
        ["B", "10.5"],
      ]),
      mapping,
    );
    expect(result.needsDecimalSeparator).toEqual(["cost"]);
  });

  it("a column of integers needs no separator", () => {
    const result = normalizeRows(
      "supplier_price_list",
      textSheet([
        ["A", "1500"],
        ["B", "$ 800"],
      ]),
      mapping,
    );
    expect(result.needsDecimalSeparator).toEqual([]);
    expect(records(result).map((record) => record?.cost)).toEqual(["1500.00", "800.00"]);
  });

  it("numeric Excel cells never go through the localized parser", async () => {
    const bytes = await xlsxBytes({
      Lista: [
        ["Código", "Precio"],
        ["A", 1.25],
        ["B", 1250],
        ["C", "1.250"],
      ],
    });
    const sheet = (await parseFile(bytes, "lista.xlsx")).sheets[0]!;
    const result = normalizeRows(
      "supplier_price_list",
      sheet,
      suggestMapping("supplier_price_list", sheet.headers),
    );

    // 1.25 is a number: it is one and a quarter whatever the column looks like.
    expect(result.rows[0]).toMatchObject({ ok: true, record: { cost: "1.25" } });
    expect(result.rows[1]).toMatchObject({ ok: true, record: { cost: "1250.00" } });
    // The only text cell is the ambiguous one, and it does not borrow evidence from the numbers.
    expect(result.needsDecimalSeparator).toEqual(["cost"]);
    expect(errorsOf(result)[2]).toEqual(["cost:ambiguous_decimal_separator"]);
  });
});

describe("normalizeRows: supplier price list", () => {
  it("reads a Latin-1 csv with a title block, section rows and decimal commas", async () => {
    const text = [
      "ACEROS DEL SUR S.A.;;",
      "Lista de precios;;Noviembre 2026",
      ";;",
      "Cód.;Descripción;Precio s/IVA",
      ";HIERROS;",
      "AC-06;Hierro aletado 6 mm;5.100,50",
      "AC-08;Hierro aletado 8 mm;8.725,75",
      ";CAÑOS;",
      "ac-06;Repetido;1,00",
      ";Sin código;10,00",
      "AC-10;Consultar;consultar",
    ].join("\r\n");
    const sheet = (await parseFile(csvBytes(text, "latin1"), "aceros.csv")).sheets[0]!;
    const mapping = suggestMapping("supplier_price_list", sheet.headers);
    expect(mapping).toEqual({ supplier_code: 0, description: 1, cost: 2 });

    const result = normalizeRows("supplier_price_list", sheet, mapping);

    expect(result.skippedRows).toBe(2);
    expect(result.rows.map((row) => row.rowNumber)).toEqual([6, 7, 9, 10, 11]);
    expect(records(result).slice(0, 2)).toEqual([
      {
        supplierCode: "AC-06",
        code: null,
        description: "Hierro aletado 6 mm",
        cost: "5100.50",
        costIncludesVat: false,
      },
      {
        supplierCode: "AC-08",
        code: null,
        description: "Hierro aletado 8 mm",
        cost: "8725.75",
        costIncludesVat: false,
      },
    ]);
    expect(errorsOf(result).slice(2)).toEqual([
      ["row:duplicate_in_file"],
      ["row:missing_article_key"],
      ["cost:invalid_number"],
    ]);
  });

  it("requires a cost", () => {
    const result = normalizeRows("supplier_price_list", textSheet([["A", ""], ["B", "-"]]), {
      supplier_code: 0,
      cost: 1,
    });
    expect(errorsOf(result)).toEqual([["cost:required"], ["cost:required"]]);
  });
});

describe("normalizeRows: customers", () => {
  const mapping = {
    legal_name: 0,
    doc_type: 1,
    doc_number: 2,
    vat_condition: 3,
    address: 4,
    phone: 5,
    email: 6,
    price_list: 7,
  };

  it("accepts Spanish variants of VAT condition and document type", () => {
    const result = normalizeRows(
      "customers",
      textSheet([
        ["Construcciones SRL", "C.U.I.T.", "30-71234567-1", "Responsable Inscripto", "Colón 1", "249 4123456", "a@example.com", "Mayorista"],
        ["Pérez Juan", "", "20284561237", "Monotributo", "", "", "", ""],
        ["Gómez María", "DNI", "31.222.333", "Cons. Final", "", "", "", ""],
        ["Cooperadora", "", "30-70998877-4", "EXENTO", "", "", "", ""],
        ["Estudio RI", "", "27-31222333-9", "RI", "", "", "", ""],
        ["Sin documento", "", "", "", "", "", "", ""],
      ]),
      mapping,
    );

    expect(records(result)).toEqual([
      {
        legalName: "Construcciones SRL",
        docType: "cuit",
        docNumber: "30712345671",
        vatCondition: "vat_registered",
        address: "Colón 1",
        phone: "249 4123456",
        email: "a@example.com",
        priceList: "Mayorista",
      },
      expect.objectContaining({ docType: "cuit", docNumber: "20284561237", vatCondition: "monotax" }),
      expect.objectContaining({ docType: "dni", docNumber: "31222333", vatCondition: "final_consumer" }),
      expect.objectContaining({ docType: "cuit", vatCondition: "vat_exempt" }),
      expect.objectContaining({ docNumber: "27312223339", vatCondition: "vat_registered" }),
      expect.objectContaining({ docType: null, docNumber: null, vatCondition: null }),
    ]);
  });

  it("validates documents, condition and email, and flags duplicates", () => {
    const result = normalizeRows(
      "customers",
      textSheet([
        ["CUIT malo", "", "30-71234567-2", "RI", "", "", "", ""],
        ["DNI malo", "DNI", "123", "CF", "", "", "", ""],
        ["Ni uno ni otro", "", "123456", "CF", "", "", "", ""],
        ["Condición rara", "", "", "Gran contribuyente", "", "", "no-es-mail", ""],
        ["Tipo raro", "Pasaporte", "31222333", "CF", "", "", "", ""],
        ["", "", "20-25111222-4", "CF", "", "", "", ""],
        ["Uno", "", "20-28456123-7", "CF", "", "", "", ""],
        ["Otro con el mismo CUIT", "", "20284561237", "CF", "", "", "", ""],
        ["Juan Sin Doc", "", "", "CF", "", "", "", ""],
        ["JUAN  SIN DOC", "", "", "CF", "", "", "", ""],
      ]),
      mapping,
    );

    expect(errorsOf(result)).toEqual([
      ["doc_number:invalid_cuit"],
      ["doc_number:invalid_dni"],
      ["doc_number:invalid_doc_number"],
      ["vat_condition:invalid_vat_condition", "email:invalid_email"],
      ["doc_type:invalid_doc_type"],
      ["legal_name:required"],
      [],
      ["row:duplicate_in_file"],
      [],
      ["row:duplicate_in_file"],
    ]);
  });
});

describe("normalizeRows: opening balances", () => {
  it("account balances: signed amounts with up to 2 decimals", () => {
    const result = normalizeRows(
      "opening_account_balances",
      textSheet([
        ["30-71234567-1", "1.250.300,50"],
        ["20-28456123-7", "-45000"],
        ["31222333", "10,555"],
        ["99", "10"],
        ["20-25111222-4", ""],
      ]),
      { doc_number: 0, amount: 1 },
    );
    expect(records(result).slice(0, 2)).toEqual([
      { docNumber: "30712345671", amount: "1250300.50" },
      { docNumber: "20284561237", amount: "-45000.00" },
    ]);
    expect(errorsOf(result).slice(2)).toEqual([
      ["amount:too_many_decimals"],
      ["doc_number:invalid_doc_number"],
      ["amount:required"],
    ]);
  });

  it("stock: quantities with up to 3 decimals, dot decimals included", () => {
    const result = normalizeRows(
      "opening_stock",
      textSheet([
        ["CEM001", "320"],
        ["ARE001", "18.5"],
        ["HIE008", "1.250"],
        ["PIN001", "0.1255"],
        ["CEM001", "1"],
      ]),
      { code: 0, quantity: 1 },
    );
    expect(result.numericColumns[0]?.used).toBe(".");
    expect(records(result).slice(0, 3)).toEqual([
      { code: "CEM001", quantity: "320.000" },
      { code: "ARE001", quantity: "18.500" },
      { code: "HIE008", quantity: "1.250" },
    ]);
    expect(errorsOf(result).slice(3)).toEqual([
      ["quantity:too_many_decimals"],
      ["row:duplicate_in_file"],
    ]);
  });

  it("stockpile: one row per customer and article, never negative", () => {
    const result = normalizeRows(
      "opening_stockpile",
      textSheet([
        ["30-71234567-1", "CEM001", "200"],
        ["30-71234567-1", "ARE001", "12,5"],
        ["30712345671", "CEM001", "5"],
        ["20-28456123-7", "CEM001", "-1"],
      ]),
      { doc_number: 0, code: 1, quantity: 2 },
    );
    expect(records(result).slice(0, 2)).toEqual([
      { docNumber: "30712345671", code: "CEM001", quantity: "200.000" },
      { docNumber: "30712345671", code: "ARE001", quantity: "12.500" },
    ]);
    expect(errorsOf(result).slice(2)).toEqual([
      ["row:duplicate_in_file"],
      ["quantity:negative_not_allowed"],
    ]);
  });
});

describe("import messages", () => {
  it("every error and warning code has its Spanish message", () => {
    expect(Object.keys(es.import.errors).sort()).toEqual([...IMPORT_ERROR_CODES].sort());
    expect(Object.keys(es.import.rowErrors).sort()).toEqual([...IMPORT_ROW_ERROR_CODES].sort());
    expect(Object.keys(es.import.rowWarnings).sort()).toEqual([...IMPORT_ROW_WARNING_CODES].sort());
  });
});

describe("normalizeRows: review fixes", () => {
  it("an Excel error cell is a cell_error on its field, not an empty cell", async () => {
    const bytes = await customXlsxBytes((workbook) => {
      const sheet = workbook.addWorksheet("Hoja1");
      sheet.addRow(["Codigo", "Descripcion", "Costo"]);
      sheet.addRow(["A", "Cal", { formula: "1/0", result: { error: "#DIV/0!" } }]);
      sheet.addRow(["B", { error: "#REF!" }, 10]);
    });
    const sheet = (await parseFile(bytes, "a.xlsx")).sheets[0]!;
    const result = normalizeRows("articles", sheet, { code: 0, description: 1, cost: 2 });
    expect(errorsOf(result)).toEqual([["cost:cell_error"], ["description:cell_error"]]);
    expect(result.rows[0]).toMatchObject({ ok: false, errors: [{ params: { value: "#DIV/0!" } }] });
  });

  it("an error text in a csv is a cell_error too, in English or Spanish Excel", () => {
    const result = normalizeRows(
      "supplier_price_list",
      textSheet([
        ["AC-1", "#N/A"],
        ["AC-2", "#¡VALOR!"],
        ["#N/D", "10,00"],
      ]),
      { supplier_code: 0, cost: 1 },
    );
    expect(errorsOf(result)).toEqual([
      ["cost:cell_error"],
      ["cost:cell_error"],
      ["supplier_code:cell_error", "row:missing_article_key"],
    ]);
  });

  it("a code in scientific notation is an error that explains the Excel cause", () => {
    const result = normalizeRows(
      "articles",
      textSheet([
        ["7,79E+12", "Cerámica"],
        ["1.23E+11", "Pegamento"],
        ["7790001234567", "Bien escrito"],
      ]),
      { code: 0, description: 1 },
    );
    expect(errorsOf(result)).toEqual([
      ["code:code_looks_like_scientific_notation"],
      ["code:code_looks_like_scientific_notation"],
      [],
    ]);
    expect(es.import.rowErrors.code_looks_like_scientific_notation).toContain("Excel");

    const prices = normalizeRows(
      "supplier_price_list",
      textSheet([["7,79E+12", "10,00"]]),
      { supplier_code: 0, cost: 1 },
    );
    expect(errorsOf(prices)).toEqual([["supplier_code:code_looks_like_scientific_notation"]]);
  });

  it("article codes repeated in another case are duplicates in the file", () => {
    const result = normalizeRows(
      "articles",
      textSheet([
        ["CEM001", "Cemento"],
        [" cem001", "Cemento otra vez"],
      ]),
      { code: 0, description: 1 },
    );
    expect(errorsOf(result)).toEqual([[], ["row:duplicate_in_file"]]);
  });

  it("opening account balances accept negatives in parentheses", () => {
    const result = normalizeRows(
      "opening_account_balances",
      textSheet([
        ["20-28456123-7", "(1.234,56)"],
        ["30-71234567-1", "( 500 )"],
        ["27-31222333-9", "(-5)"],
      ]),
      { doc_number: 0, amount: 1 },
    );
    expect(records(result)).toEqual([
      { docNumber: "20284561237", amount: "-1234.56" },
      { docNumber: "30712345671", amount: "-500.00" },
      null,
    ]);
    expect(errorsOf(result)[2]).toEqual(["amount:invalid_number"]);
    expect(result.numericColumns[0]).toMatchObject({ detected: ",", ambiguous: false });
  });

  it("parentheses are not a negative anywhere else", () => {
    const result = normalizeRows("opening_stock", textSheet([["A", "(5)"]]), {
      code: 0,
      quantity: 1,
    });
    expect(errorsOf(result)).toEqual([["quantity:invalid_number"]]);
  });

  it("cost_rounded shows both values in the same es-AR format", () => {
    const result = normalizeRows("articles", textSheet([["A", "Cal", "1.234,567"]]), {
      code: 0,
      description: 1,
      cost: 2,
    });
    expect(result.rows[0]).toMatchObject({
      ok: true,
      warnings: [{ code: "cost_rounded", params: { from: "1.234,567", to: "1.234,57" } }],
    });
  });
});