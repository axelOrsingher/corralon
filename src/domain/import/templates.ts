import ExcelJS from "exceljs";
import Papa from "papaparse";

import { es, t } from "@/i18n/es";

import { tryParseLocalizedDecimal } from "../money";
import { IMPORT_REQUIRE_ONE_OF, importFields } from "./fields";
import { type ImportFieldSpec, type ImportKind, NUMERIC_FIELD_TYPES } from "./types";

/**
 * Downloadable templates: the header row with the Spanish label of every field, a few example
 * rows and (xlsx only) a second sheet explaining each column. Every text comes from
 * `src/i18n/es.ts` (`import.fields`, `import.examples`, `import.templates`).
 *
 * This module pulls in exceljs and papaparse: import it from server code only
 * (`@/domain/import/templates`), it is not re-exported by the folder's index.
 */

export type TemplateFormat = "xlsx" | "csv";

export interface ImportTemplate {
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
}

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const UTF8_BOM = "﻿";

/** Example rows of a kind as written in es.ts: field key -> text in es-AR format. */
function exampleRows(kind: ImportKind): Record<string, string>[] {
  return Object.values(es.import.examples[kind]);
}

function isNumericField(spec: ImportFieldSpec): boolean {
  return (NUMERIC_FIELD_TYPES as readonly string[]).includes(spec.type) || spec.type === "vat_rate";
}

/** Numbers go to Excel as numeric cells, so the template shows how a filled sheet looks. */
function xlsxValue(spec: ImportFieldSpec, text: string): string | number | null {
  if (text === "") return null;
  if (!isNumericField(spec)) return text;
  const parsed = tryParseLocalizedDecimal(text, { decimalSeparator: "," });
  return parsed === null ? text : parsed.toNumber();
}

function requiredText(kind: ImportKind, spec: ImportFieldSpec): string {
  if (spec.required) return t("import.templates.required.yes");
  const groups: readonly (readonly string[])[] = IMPORT_REQUIRE_ONE_OF[kind] ?? [];
  return groups.some((group) => group.includes(spec.key))
    ? t("import.templates.required.oneOf")
    : t("import.templates.required.no");
}

async function buildXlsx(kind: ImportKind): Promise<Uint8Array> {
  const fields = importFields(kind);
  const workbook = new ExcelJS.Workbook();

  const data = workbook.addWorksheet(t("import.templates.dataSheet"));
  data.addRow(fields.map((spec) => t(spec.labelKey)));
  data.getRow(1).font = { bold: true };
  for (const example of exampleRows(kind)) {
    data.addRow(fields.map((spec) => xlsxValue(spec, example[spec.key] ?? "")));
  }
  data.columns.forEach((column, index) => {
    const spec = fields[index];
    column.width = Math.max(14, (spec ? t(spec.labelKey).length : 0) + 6);
  });
  data.views = [{ state: "frozen", ySplit: 1 }];

  const notes = workbook.addWorksheet(t("import.templates.notesSheet"));
  notes.addRow([t(`import.kinds.${kind}`)]);
  notes.getRow(1).font = { bold: true, size: 13 };
  notes.addRow([t("import.templates.intro")]);
  notes.addRow([]);
  notes.addRow([
    t("import.templates.notesColumns.column"),
    t("import.templates.notesColumns.required"),
    t("import.templates.notesColumns.help"),
  ]);
  notes.getRow(4).font = { bold: true };
  for (const spec of fields) {
    notes.addRow([t(spec.labelKey), requiredText(kind, spec), t(spec.helpKey)]);
  }
  notes.addRow([]);
  notes.addRow([t("import.templates.numbersNote")]);
  notes.addRow([t("import.templates.examplesNote")]);
  notes.getColumn(1).width = 28;
  notes.getColumn(2).width = 16;
  notes.getColumn(3).width = 110;

  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

/** `;` separated with BOM and decimal comma: what Excel in Spanish opens with a double click. */
function buildCsv(kind: ImportKind): Uint8Array {
  const fields = importFields(kind);
  const csv = Papa.unparse(
    {
      fields: fields.map((spec) => t(spec.labelKey)),
      data: exampleRows(kind).map((example) => fields.map((spec) => example[spec.key] ?? "")),
    },
    { delimiter: ";", newline: "\r\n" },
  );
  return new TextEncoder().encode(`${UTF8_BOM}${csv}\r\n`);
}

/** Template file of an import kind, as xlsx (default, with a notes sheet) or csv. */
export async function buildTemplate(
  kind: ImportKind,
  format: TemplateFormat = "xlsx",
): Promise<ImportTemplate> {
  const name = t(`import.templates.fileNames.${kind}`);
  if (format === "csv") {
    return { fileName: `${name}.csv`, mimeType: "text/csv; charset=utf-8", bytes: buildCsv(kind) };
  }
  return { fileName: `${name}.xlsx`, mimeType: XLSX_MIME, bytes: await buildXlsx(kind) };
}
