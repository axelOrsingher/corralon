import ExcelJS from "exceljs";

import type { ImportSheetData } from "./normalize";

/** Fixture builders for the import tests: files are generated in memory, none is stored. */

export type FixtureCell = string | number | null;

export async function xlsxBytes(
  sheets: Record<string, readonly (readonly FixtureCell[])[]>,
): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  for (const [name, rows] of Object.entries(sheets)) {
    const worksheet = workbook.addWorksheet(name);
    for (const row of rows) worksheet.addRow([...row]);
  }
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

/** A workbook built by hand (merges, formats, hidden sheets, odd cells). */
export async function customXlsxBytes(build: (workbook: ExcelJS.Workbook) => void): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  build(workbook);
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

/** A big one-sheet workbook written with the streaming writer (fast for 100k+ rows). */
export async function bigXlsxBytes(rowCount: number): Promise<Uint8Array> {
  const { PassThrough } = await import("node:stream");
  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  stream.on("data", (chunk: Buffer) => chunks.push(chunk));
  const writer = new ExcelJS.stream.xlsx.WorkbookWriter({ stream, useSharedStrings: true });
  const sheet = writer.addWorksheet("Hoja1");
  sheet.addRow(["Codigo", "Precio"]).commit();
  for (let index = 0; index < rowCount; index += 1) sheet.addRow([`A${index}`, index]).commit();
  sheet.commit();
  await writer.commit();
  return new Uint8Array(Buffer.concat(chunks));
}

export function csvBytes(text: string, encoding: "utf8" | "latin1" = "utf8"): Uint8Array {
  return new Uint8Array(Buffer.from(text, encoding));
}

/** A sheet of text cells, as a csv would give it. */
export function textSheet(rows: readonly (readonly string[])[]): ImportSheetData {
  return { rows };
}
