import { describe, expect, it } from "vitest";

import { MAX_IMPORT_COLUMNS, MAX_IMPORT_ROWS, parseFile } from "./parse-file";
import { bigXlsxBytes, csvBytes, customXlsxBytes, xlsxBytes } from "./test-fixtures";
import { ImportError } from "./types";

async function errorCodeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ImportError) return error.code;
    throw error;
  }
  return "no error";
}

describe("parseFile: xlsx", () => {
  it("reads headers and rows; numeric cells become canonical decimals, text stays raw", async () => {
    const bytes = await xlsxBytes({
      Lista: [
        ["Código", "Descripción", "Precio"],
        ["A-1", "Cemento x 50 kg", 1.25],
        [1002, "Cal", 12500],
        ["A-3", "Arena", "1.250"],
        ["A-4", "Hierro 8", 0.1 + 0.2],
      ],
    });
    const file = await parseFile(bytes, "lista.xlsx");

    expect(file.format).toBe("xlsx");
    expect(file.sheets).toHaveLength(1);
    const sheet = file.sheets[0]!;
    expect(sheet.name).toBe("Lista");
    expect(sheet.headers).toEqual(["Código", "Descripción", "Precio"]);
    expect(sheet.rows).toEqual([
      ["A-1", "Cemento x 50 kg", "1.25"],
      ["1002", "Cal", "12500"],
      ["A-3", "Arena", "1.250"],
      ["A-4", "Hierro 8", "0.3"],
    ]);
    // Only real numeric cells are flagged: the text "1.250" is still ambiguous.
    expect(sheet.numeric.map((row) => row[2])).toEqual([true, true, false, true]);
    expect(sheet.numeric[1]![0]).toBe(true);
    expect(sheet.headerRowNumber).toBe(1);
    expect(sheet.rowNumbers).toEqual([2, 3, 4, 5]);
  });

  it("skips a title block above the header and empty rows", async () => {
    const bytes = await xlsxBytes({
      Hoja1: [
        ["ACEROS DEL SUR S.A."],
        ["Lista de precios", null, "Vigencia: 01/11/2026"],
        [],
        ["Cód.", "Detalle", "P. Lista"],
        ["AC-1", "Hierro 6 mm", 5100.5],
        [],
        ["AC-2", "Hierro 8 mm", 8725.75],
      ],
    });
    const sheet = (await parseFile(bytes, "aceros.xlsx")).sheets[0]!;

    expect(sheet.headerRowNumber).toBe(4);
    expect(sheet.headers).toEqual(["Cód.", "Detalle", "P. Lista"]);
    expect(sheet.rows.map((row) => row[0])).toEqual(["AC-1", "AC-2"]);
    expect(sheet.rowNumbers).toEqual([5, 7]);
  });

  it("finds the header by shape when its titles are unknown, and accepts an override", async () => {
    const rows = [
      ["Distribuidora X"],
      ["Item", "Valor"],
      ["Z1", 10],
      ["Z2", 20],
    ] as const;
    const bytes = await xlsxBytes({ Hoja1: rows });

    const detected = (await parseFile(bytes, "x.xlsx")).sheets[0]!;
    expect(detected.headers).toEqual(["Item", "Valor"]);

    const forced = (await parseFile(bytes, "x.xlsx", { headerRow: 3 })).sheets[0]!;
    expect(forced.headers).toEqual(["Z1", "10"]);
    expect(forced.rows).toEqual([["Z2", "20"]]);
  });

  it("returns every sheet with content, the first one first", async () => {
    const bytes = await xlsxBytes({
      Precios: [
        ["Codigo", "Precio"],
        ["A", 1],
      ],
      Vacia: [],
      Otros: [
        ["Codigo", "Precio"],
        ["B", 2],
      ],
    });
    const file = await parseFile(bytes, "varias.xlsx");
    expect(file.sheets.map((sheet) => sheet.name)).toEqual(["Precios", "Otros"]);
  });

  it("uses the calculated value of formula cells", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet("Hoja1");
    worksheet.addRow(["Codigo", "Precio"]);
    worksheet.addRow(["A", { formula: "100*1.21", result: 121 }]);
    const bytes = new Uint8Array(await workbook.xlsx.writeBuffer());

    const sheet = (await parseFile(bytes, "formulas.xlsx")).sheets[0]!;
    expect(sheet.rows).toEqual([["A", "121"]]);
    expect(sheet.numeric).toEqual([[false, true]]);
  });

  it("rejects a sheet over the row cap with a clear error", async () => {
    const rows: (string | number)[][] = [["Codigo", "Precio"]];
    for (let index = 0; index < MAX_IMPORT_ROWS + 1; index += 1) rows.push([`A${index}`, index]);
    const bytes = await xlsxBytes({ Hoja1: rows });

    await expect(parseFile(bytes, "enorme.xlsx")).rejects.toMatchObject({
      code: "too_many_rows",
      params: { max: MAX_IMPORT_ROWS, sheet: "Hoja1" },
    });
  }, 60_000);

  it("rejects what is not a real xlsx", async () => {
    expect(await errorCodeOf(parseFile(csvBytes("no soy un zip"), "roto.xlsx"))).toBe(
      "unreadable_file",
    );
  });
});

describe("parseFile: csv", () => {
  it("reads a Latin-1 file separated by ';' with decimal commas and quoted fields", async () => {
    const text = [
      "Código;Descripción;Precio s/IVA",
      'A-1;"Caño PVC 110; 4 m";1.234,56',
      'A-2;Ladrillo "común";95,5',
      "A-3;Año nuevo ñandú;1000",
    ].join("\r\n");
    const file = await parseFile(csvBytes(text, "latin1"), "lista.csv");

    expect(file.delimiter).toBe(";");
    expect(file.encoding).toBe("windows-1252");
    const sheet = file.sheets[0]!;
    expect(sheet.headers).toEqual(["Código", "Descripción", "Precio s/IVA"]);
    expect(sheet.rows).toEqual([
      ["A-1", "Caño PVC 110; 4 m", "1.234,56"],
      ["A-2", 'Ladrillo "común"', "95,5"],
      ["A-3", "Año nuevo ñandú", "1000"],
    ]);
    expect(sheet.numeric.flat().every((flag) => !flag)).toBe(true);
  });

  it("reads UTF-8 with BOM", async () => {
    const file = await parseFile(csvBytes("﻿Código;Descripción\r\nA;Ñandú\r\n"), "a.csv");
    expect(file.encoding).toBe("utf-8");
    expect(file.sheets[0]!.headers).toEqual(["Código", "Descripción"]);
    expect(file.sheets[0]!.rows).toEqual([["A", "Ñandú"]]);
  });

  it("detects comma and tab delimiters", async () => {
    const comma = await parseFile(
      csvBytes('codigo,descripcion,precio\nA,"Cal, bolsa",10.5\nB,Arena,20.25\n'),
      "a.csv",
    );
    expect(comma.delimiter).toBe(",");
    expect(comma.sheets[0]!.rows[0]).toEqual(["A", "Cal, bolsa", "10.5"]);

    const tab = await parseFile(csvBytes("codigo\tprecio\nA\t10,5\nB\t20,25\n"), "a.txt");
    expect(tab.delimiter).toBe("\t");
    expect(tab.sheets[0]!.rows).toEqual([
      ["A", "10,5"],
      ["B", "20,25"],
    ]);
  });

  it("skips title lines above the header", async () => {
    const text = "Lista de precios noviembre\n\nCodigo;Detalle;Precio\nA;Cal;10,5\n";
    const sheet = (await parseFile(csvBytes(text), "a.csv")).sheets[0]!;
    expect(sheet.headerRowNumber).toBe(3);
    expect(sheet.rows).toEqual([["A", "Cal", "10,5"]]);
    expect(sheet.rowNumbers).toEqual([4]);
  });

  it("applies the row cap", async () => {
    const text = "Codigo;Precio\nA;1\nB;2\nC;3\n";
    await expect(parseFile(csvBytes(text), "a.csv", { maxRows: 2 })).rejects.toMatchObject({
      code: "too_many_rows",
      params: { max: 2 },
    });
  });
});

describe("parseFile: file checks", () => {
  it("rejects unknown and legacy types, and empty files", async () => {
    expect(await errorCodeOf(parseFile(csvBytes("x"), "lista.pdf"))).toBe("unsupported_file_type");
    expect(await errorCodeOf(parseFile(csvBytes("x"), "lista.xls"))).toBe("legacy_xls_file");
    expect(await errorCodeOf(parseFile(new Uint8Array(), "lista.csv"))).toBe("empty_file");
    expect(await errorCodeOf(parseFile(csvBytes(" \n \n"), "lista.csv"))).toBe("empty_file");
  });
});

describe("parseFile: review fixes", () => {
  it("a stray value far to the right does not widen the table", async () => {
    const rows: (string | number)[][] = [["Código", "Descripción", "Precio"]];
    for (let index = 0; index < 2_000; index += 1) rows.push([`A${index}`, "Cal", index]);
    const bytes = await customXlsxBytes((workbook) => {
      const sheet = workbook.addWorksheet("Hoja1");
      for (const row of rows) sheet.addRow(row);
      sheet.getCell("XFD500").value = "suelto";
    });

    const started = Date.now();
    const sheet = (await parseFile(bytes, "ancho.xlsx")).sheets[0]!;
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(sheet.headers).toEqual(["Código", "Descripción", "Precio"]);
    expect(sheet.rows).toHaveLength(2_000);
    expect(sheet.rows.every((row) => row.length === 3)).toBe(true);
  }, 30_000);

  it("cuts the table at the last column with a title", async () => {
    const bytes = await xlsxBytes({
      Hoja1: [
        ["Código", "Precio"],
        ["A", 10, "nota sin título"],
      ],
    });
    const sheet = (await parseFile(bytes, "a.xlsx")).sheets[0]!;
    expect(sheet.headers).toEqual(["Código", "Precio"]);
    expect(sheet.rows).toEqual([["A", "10"]]);
  });

  it("rejects a header row wider than the column cap", async () => {
    const bytes = await customXlsxBytes((workbook) => {
      const sheet = workbook.addWorksheet("Hoja1");
      sheet.addRow(["Código", "Descripción", "Precio"]);
      sheet.getCell(1, MAX_IMPORT_COLUMNS + 50).value = "Otro título";
      sheet.addRow(["A", "Cal", 10]);
    });
    await expect(parseFile(bytes, "a.xlsx")).rejects.toMatchObject({
      code: "too_many_columns",
      params: { max: MAX_IMPORT_COLUMNS, count: MAX_IMPORT_COLUMNS + 50, sheet: "Hoja1" },
    });
  });

  it("fails fast on a 300.000-row sheet, before loading it", async () => {
    const bytes = await bigXlsxBytes(300_000);
    const started = Date.now();
    await expect(parseFile(bytes, "enorme.xlsx")).rejects.toMatchObject({
      code: "too_many_rows",
      params: { max: MAX_IMPORT_ROWS, sheet: "Hoja1" },
    });
    // Loading it whole takes far longer (and hundreds of MB); the pre-scan stops at the cap.
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 60_000);

  it("only the top-left cell of a merged range has a value", async () => {
    const bytes = await customXlsxBytes((workbook) => {
      const sheet = workbook.addWorksheet("Hoja1");
      // A merged title that, copied into every cell, would look like a header.
      sheet.addRow(["Lista de precios"]);
      sheet.mergeCells("A1:C1");
      sheet.addRow(["Cód.", "Detalle", "P. Lista"]);
      sheet.addRow(["A-1", "Descripción larga que ocupa dos celdas"]);
      sheet.mergeCells("B3:C3");
      sheet.addRow(["A-2", "Cal", 10]);
    });
    const sheet = (await parseFile(bytes, "merge.xlsx")).sheets[0]!;
    expect(sheet.headerRowNumber).toBe(2);
    expect(sheet.headers).toEqual(["Cód.", "Detalle", "P. Lista"]);
    expect(sheet.rows).toEqual([
      ["A-1", "Descripción larga que ocupa dos celdas", ""],
      ["A-2", "Cal", "10"],
    ]);
  });

  it("a title repeated in several cells counts once when looking for the header", async () => {
    const bytes = await xlsxBytes({
      Hoja1: [
        ["Precio", "Precio", "Precio", "Precio"],
        ["Código", "Descripción", "Costo"],
        ["A", "Cal", 10],
      ],
    });
    const sheet = (await parseFile(bytes, "a.xlsx")).sheets[0]!;
    expect(sheet.headerRowNumber).toBe(2);
  });

  it("lists hidden sheets but does not offer them first", async () => {
    const bytes = await customXlsxBytes((workbook) => {
      const hidden = workbook.addWorksheet("Calculos", { state: "hidden" });
      hidden.addRow(["Codigo", "Precio"]);
      hidden.addRow(["X", 1]);
      const visible = workbook.addWorksheet("Lista");
      visible.addRow(["Codigo", "Precio"]);
      visible.addRow(["A", 2]);
    });
    const file = await parseFile(bytes, "a.xlsx");
    expect(file.sheets.map((sheet) => [sheet.name, sheet.hidden])).toEqual([
      ["Calculos", true],
      ["Lista", false],
    ]);
    expect(file.defaultSheetIndex).toBe(1);
  });

  it("keeps the leading zeros of a zero-padded number format", async () => {
    const bytes = await customXlsxBytes((workbook) => {
      const sheet = workbook.addWorksheet("Hoja1");
      sheet.addRow(["Codigo", "Precio"]);
      sheet.addRow([123, 10]).getCell(1).numFmt = "000000";
      sheet.addRow([4567, 20]).getCell(1).numFmt = "00000";
      sheet.addRow([89, 30]);
    });
    const sheet = (await parseFile(bytes, "a.xlsx")).sheets[0]!;
    expect(sheet.rows.map((row) => row[0])).toEqual(["000123", "04567", "89"]);
  });

  it("keeps the error text of formula and error cells", async () => {
    const bytes = await customXlsxBytes((workbook) => {
      const sheet = workbook.addWorksheet("Hoja1");
      sheet.addRow(["Codigo", "Precio", "Costo"]);
      sheet.addRow(["A", { formula: "1/0", result: { error: "#DIV/0!" } }, { error: "#N/A" }]);
    });
    const sheet = (await parseFile(bytes, "a.xlsx")).sheets[0]!;
    expect(sheet.rows).toEqual([["A", "#DIV/0!", "#N/A"]]);
    expect(sheet.numeric).toEqual([[false, false, false]]);
  });

  it("detects ';' when descriptions are full of commas", async () => {
    const lines = ["Código;Descripción;Precio"];
    for (let index = 0; index < 10; index += 1) {
      lines.push(`C${index};Hierro 8mm, barra 12m, ADN 420;1234,56`);
    }
    const file = await parseFile(csvBytes(lines.join("\r\n")), "lista.csv");
    expect(file.delimiter).toBe(";");
    expect(file.sheets[0]!.headers).toEqual(["Código", "Descripción", "Precio"]);
    expect(file.sheets[0]!.rows[0]).toEqual(["C0", "Hierro 8mm, barra 12m, ADN 420", "1234,56"]);
  });
});