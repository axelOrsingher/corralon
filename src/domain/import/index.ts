/**
 * Import engine (pure: no database, no Next). Call order, used by the admin importer (T09):
 *
 *   parseFile -> suggestMapping -> normalizeRows -> computeDiff
 *
 * This index only re-exports the light modules, safe to import from client components.
 * `parseFile` and `buildTemplate` pull in exceljs and papaparse and are imported from their
 * own files, in server code: `@/domain/import/parse-file`, `@/domain/import/templates`.
 */
export * from "./diff";
export * from "./fields";
export * from "./mapping";
export * from "./names";
export * from "./normalize";
export * from "./types";
export { parseDocType, parseUnit, parseVatCondition, parseVatRate } from "./vocabulary";
export { codeKey } from "./text";
export type { ParsedFile, ParsedSheet, ParseFileOptions, CsvDelimiter } from "./parse-file";
export type { ImportTemplate, TemplateFormat } from "./templates";
