"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { isDomainError } from "@/domain/errors";
import {
  type ColumnMapping,
  IMPORT_KINDS,
  importErrorKey,
  importFields,
  type ImportKind,
  isImportError,
} from "@/domain/import";
import { MAX_IMPORT_FILE_BYTES } from "@/domain/import/parse-file";
import { t } from "@/i18n/es";
import { type ActionFailure, type ActionResult, domainFailure } from "@/lib/action-result";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import {
  applyImport,
  type ImportFileInput,
  type ImportRequest,
  inspectImportFile,
  previewImport,
} from "@/server/services/imports";

import { IMPORT_PATH } from "./kinds";
import { buildPreviewView } from "./preview-view";
import type { ApplyView, ImportParams, InspectionView, PreviewView } from "./view-types";

/**
 * The importer's server actions. The file travels with every call (FormData: `file` + the
 * JSON `params`): nothing is kept on the server between steps, and confirming parses the file
 * again and recomputes everything (DECISIONES 47). The body limit is raised for this in
 * next.config.ts.
 */

export type InspectResult = ActionResult<{ inspection: InspectionView }>;
export type PreviewResult = ActionResult<{ preview: PreviewView }>;
export type ApplyResult = ActionResult<{ result: ApplyView }> | ImportActionFailure;

const FINGERPRINT = /^[0-9a-f]{64}$/;
const index = z.number().int().min(0).max(10_000);

const paramsSchema = z.object({
  kind: z.enum(IMPORT_KINDS),
  sheetIndex: index.optional(),
  headerRow: z.number().int().min(1).max(1_000_000).optional(),
  delimiter: z.enum([";", ",", "\t"]).optional(),
  mapping: z.record(z.string().max(40), index).optional(),
  costsIncludeVat: z.boolean().nullable().optional(),
  decimalSeparators: z.record(z.string().max(40), z.enum([",", "."])).optional(),
  supplierId: z.number().int().positive().nullable().optional(),
  fingerprint: z.string().regex(FINGERPRINT).optional(),
  abortOnErrors: z.boolean().optional(),
  replaceWithOperations: z.boolean().optional(),
});

type Parsed = { ok: true; params: ImportParams; file: ImportFileInput } | ActionFailure;

async function readForm(formData: FormData): Promise<Parsed> {
  const rawParams = formData.get("params");
  const file = formData.get("file");
  if (typeof rawParams !== "string") return { ok: false, error: t("importer.invalidInput") };
  let json: unknown;
  try {
    json = JSON.parse(rawParams);
  } catch {
    return { ok: false, error: t("importer.invalidInput") };
  }
  const parsed = paramsSchema.safeParse(json);
  if (!parsed.success) return { ok: false, error: t("importer.invalidInput") };
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: t("importer.noFile") };
  if (file.size > MAX_IMPORT_FILE_BYTES) {
    return {
      ok: false,
      error: t(importErrorKey("file_too_large"), { maxMb: MAX_IMPORT_FILE_BYTES / (1024 * 1024) }),
    };
  }
  return {
    ok: true,
    params: parsed.data,
    file: { name: file.name.slice(0, 255), bytes: new Uint8Array(await file.arrayBuffer()) },
  };
}

/** Only the field keys of the kind; anything else in the posted mapping is dropped. */
function mappingOf(kind: ImportKind, posted: Record<string, number> = {}): ColumnMapping {
  const mapping: Record<string, number> = {};
  for (const spec of importFields(kind)) {
    const column = posted[spec.key];
    if (column !== undefined) mapping[spec.key] = column;
  }
  return mapping as ColumnMapping;
}

function requestOf(params: ImportParams, file: ImportFileInput): ImportRequest {
  const fields = new Set(importFields(params.kind).map((spec) => spec.key));
  const separators = Object.fromEntries(
    Object.entries(params.decimalSeparators ?? {}).filter(([field]) => fields.has(field)),
  );
  return {
    kind: params.kind,
    file,
    sheet: {
      sheetIndex: params.sheetIndex,
      headerRow: params.headerRow,
      delimiter: params.delimiter,
    },
    mapping: mappingOf(params.kind, params.mapping),
    options: {
      costsIncludeVat: params.costsIncludeVat ?? null,
      decimalSeparators: separators,
      supplierId: params.supplierId ?? null,
      replaceBalancesWithOperations: params.replaceWithOperations === true,
    },
  };
}

/**
 * A failure of the importer. `stale` = the preview no longer matches the data
 * (`import_preview_stale`): the only case where the wizard offers to compute it again.
 */
export type ImportActionFailure = ActionFailure & { stale?: true };

/** Import (file-level) and domain errors become a Spanish message; anything else is rethrown. */
function failure(error: unknown): ImportActionFailure {
  if (isImportError(error)) return { ok: false, error: t(importErrorKey(error.code), error.params) };
  if (isDomainError(error)) {
    return error.code === "import_preview_stale"
      ? { ...domainFailure(error), stale: true }
      : domainFailure(error);
  }
  throw error;
}

/** Reads the file: sheets, header row, columns with sample values, suggested mapping. */
export async function inspectImportAction(formData: FormData): Promise<InspectResult> {
  await requireArea("admin");
  const form = await readForm(formData);
  if (!form.ok) return form;
  try {
    const inspection = await inspectImportFile(form.params.kind, form.file, {
      sheetIndex: form.params.sheetIndex,
      headerRow: form.params.headerRow,
      delimiter: form.params.delimiter,
    });
    return { ok: true, inspection: { ...inspection, fileName: form.file.name } };
  } catch (error) {
    return failure(error);
  }
}

/** Computes what the import would do. Writes nothing. */
export async function previewImportAction(formData: FormData): Promise<PreviewResult> {
  await requireArea("admin");
  const form = await readForm(formData);
  if (!form.ok) return form;
  try {
    const preview = await previewImport(getDb(), requestOf(form.params, form.file));
    return {
      ok: true,
      preview: buildPreviewView(preview, form.params.kind, form.params.replaceWithOperations === true),
    };
  } catch (error) {
    return failure(error);
  }
}

/**
 * Confirms the import. Only the file and the choices travel from the browser: the service
 * recomputes the diff inside the transaction and refuses a stale preview.
 */
export async function applyImportAction(formData: FormData): Promise<ApplyResult> {
  const user = await requireArea("admin");
  const form = await readForm(formData);
  if (!form.ok) return form;
  const { fingerprint } = form.params;
  if (fingerprint === undefined) return { ok: false, error: t("importer.invalidInput") };
  try {
    const result = await applyImport(getDb(), requestOf(form.params, form.file), { userId: user.id }, {
      fingerprint,
      abortOnErrors: form.params.abortOnErrors === true,
    });
    revalidatePath(IMPORT_PATH);
    revalidatePath("/admin/articulos");
    revalidatePath("/mostrador/clientes");
    return {
      ok: true,
      result: {
        kind: result.kind,
        applied: result.applied,
        unchanged: result.summary.unchanged,
        skipped: result.skipped,
        unmatched: result.summary.unmatched,
        historyRows: result.historyRows,
        movements: result.movements,
        supplierId: result.supplierId,
      },
    };
  } catch (error) {
    return failure(error);
  }
}
