"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { FormField, NativeSelect } from "@/components/form/field";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  type CsvDelimiter,
  IMPORT_KINDS,
  type ImportKind,
  OPENING_BALANCE_KINDS,
} from "@/domain/import";
import { t } from "@/i18n/es";
import { cn } from "@/lib/utils";

import {
  applyImportAction,
  type ApplyResult,
  inspectImportAction,
  previewImportAction,
} from "./actions";
import { IMPORT_PATH, templateHref } from "./kinds";
import { effectiveVat, MappingStep, type MappingSettings, mappingProblems } from "./mapping-step";
import { PreviewStep } from "./preview-step";
import type { ApplyView, ImportParams, InspectionView, PreviewView } from "./view-types";

/** Same cap as the server (`MAX_IMPORT_FILE_BYTES`), checked before uploading anything. */
const MAX_FILE_MB = 15;
const ACCEPTED = /\.(xlsx|csv|txt|tsv)$/i;

type Step = "kind" | "file" | "mapping" | "preview" | "result";
const STEPS: readonly Step[] = ["kind", "file", "mapping", "preview", "result"];

const EMPTY_SETTINGS: MappingSettings = {
  mapping: {},
  vatAnswer: null,
  decimalSeparators: {},
  supplierId: "",
};

function formDataOf(file: File, params: ImportParams): FormData {
  const data = new FormData();
  data.set("file", file);
  data.set("params", JSON.stringify(params));
  return data;
}

function StepList({ current }: { current: Step }) {
  const position = STEPS.indexOf(current);
  return (
    <ol aria-label={t("importer.steps.label")} className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
      {STEPS.map((step, index) => (
        <li
          key={step}
          aria-current={step === current ? "step" : undefined}
          className={cn(
            "flex items-center gap-1.5",
            index === position ? "font-semibold text-foreground" : "text-muted-foreground",
          )}
        >
          <span
            className={cn(
              "flex size-5 items-center justify-center rounded-full text-xs tabular-nums ring-1",
              index <= position ? "bg-primary text-primary-foreground ring-primary" : "ring-foreground/20",
            )}
          >
            {index + 1}
          </span>
          {t(`importer.steps.${step}`)}
        </li>
      ))}
    </ol>
  );
}

function KindStep({ onChoose }: { onChoose: (kind: ImportKind) => void }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">{t("importer.kinds.title")}</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {IMPORT_KINDS.map((kind) => (
          <div
            key={kind}
            className="flex flex-col gap-3 rounded-xl p-4 ring-1 ring-foreground/10"
          >
            <div className="flex flex-col gap-1">
              <h3 className="font-medium">{t(`import.kinds.${kind}`)}</h3>
              <p className="text-sm text-muted-foreground">
                {t(`importer.kinds.descriptions.${kind}`)}
              </p>
            </div>
            <div className="mt-auto flex flex-wrap items-center gap-2">
              <Button type="button" onClick={() => onChoose(kind)}>
                {t("importer.kinds.choose")}
              </Button>
              <span className="text-xs text-muted-foreground">{t("importer.kinds.templates")}</span>
              <a
                href={templateHref(kind, "xlsx")}
                className={buttonVariants({ variant: "link", size: "sm" })}
                download
              >
                {t("importer.kinds.xlsx")}
              </a>
              <a
                href={templateHref(kind, "csv")}
                className={buttonVariants({ variant: "link", size: "sm" })}
                download
              >
                {t("importer.kinds.csv")}
              </a>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

const DELIMITERS: { value: CsvDelimiter; key: "semicolon" | "comma" | "tab" }[] = [
  { value: ";", key: "semicolon" },
  { value: ",", key: "comma" },
  { value: "\t", key: "tab" },
];

function FileStep({
  kind,
  inspection,
  pending,
  onFile,
  onReread,
  onContinue,
  onBack,
}: {
  kind: ImportKind;
  inspection: InspectionView | null;
  pending: boolean;
  onFile: (file: File) => void;
  onReread: (choice: { sheetIndex: number; headerRow?: number; delimiter?: CsvDelimiter }) => void;
  onContinue: () => void;
  onBack: () => void;
}) {
  const [headerRow, setHeaderRow] = useState(inspection ? String(inspection.headerRowNumber) : "");
  const isOpening = (OPENING_BALANCE_KINDS as readonly string[]).includes(kind);

  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">
        {t(`import.kinds.${kind}`)} · {t("importer.file.title")}
      </h2>
      {isOpening ? <p className="text-sm text-muted-foreground">{t("importer.kinds.openingNote")}</p> : null}

      <FormField htmlFor="import-file" label={t("importer.file.label", { maxMb: MAX_FILE_MB })}>
        {/* The native file input speaks the browser's language ("Choose file"): it stays for the
            keyboard and screen readers but is drawn as a Spanish button (T21). */}
        <div className="flex flex-wrap items-center gap-3">
          <input
            id="import-file"
            type="file"
            accept=".xlsx,.csv,.txt,.tsv"
            disabled={pending}
            onChange={(event) => {
              const chosen = event.target.files?.[0];
              if (chosen) onFile(chosen);
            }}
            className="peer sr-only"
          />
          <label
            htmlFor="import-file"
            aria-hidden="true"
            className={cn(
              buttonVariants({ variant: "outline" }),
              "cursor-pointer peer-focus-visible:ring-3 peer-focus-visible:ring-ring/50 peer-disabled:pointer-events-none peer-disabled:opacity-50",
            )}
          >
            {t("common.chooseFile")}
          </label>
          <span className="text-sm text-muted-foreground break-all">
            {inspection?.fileName ?? t("common.noFileChosen")}
          </span>
        </div>
      </FormField>

      {pending ? <p className="text-sm text-muted-foreground">{t("importer.file.reading")}</p> : null}

      {inspection ? (
        <div className="flex flex-col gap-4 rounded-xl p-4 ring-1 ring-foreground/10">
          <p className="text-sm font-medium">
            {t("importer.file.selected", {
              name: inspection.fileName,
              format: inspection.format.toUpperCase(),
              rows: inspection.rowCount,
              row: inspection.headerRowNumber,
            })}
          </p>
          <div className="grid gap-4 sm:grid-cols-3">
            {inspection.sheets.length > 1 ? (
              <FormField htmlFor="import-sheet" label={t("importer.file.sheet")}>
                <NativeSelect
                  id="import-sheet"
                  value={inspection.sheetIndex}
                  disabled={pending}
                  onChange={(event) => onReread({ sheetIndex: Number(event.target.value) })}
                >
                  {inspection.sheets.map((sheet, index) => (
                    <option key={`${index}-${sheet.name}`} value={index}>
                      {t(sheet.hidden ? "importer.file.hiddenSheetOption" : "importer.file.sheetOption", {
                        name: sheet.name,
                        count: sheet.rowCount,
                      })}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
            ) : null}
            <FormField
              htmlFor="import-header-row"
              label={t("importer.file.headerRow")}
              hint={t("importer.file.headerRowHint")}
            >
              <div className="flex gap-2">
                <Input
                  id="import-header-row"
                  inputMode="numeric"
                  value={headerRow}
                  onChange={(event) => setHeaderRow(event.target.value.replace(/\D/g, ""))}
                  className="h-9 w-24 tabular-nums"
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending || headerRow === "" || Number(headerRow) < 1}
                  onClick={() =>
                    onReread({
                      sheetIndex: inspection.sheetIndex,
                      headerRow: Number(headerRow),
                      delimiter: inspection.delimiter ?? undefined,
                    })
                  }
                >
                  {t("importer.file.reread")}
                </Button>
              </div>
            </FormField>
            {inspection.format === "csv" ? (
              <FormField htmlFor="import-delimiter" label={t("importer.file.delimiter")}>
                <NativeSelect
                  id="import-delimiter"
                  value={inspection.delimiter ?? ";"}
                  disabled={pending}
                  onChange={(event) =>
                    onReread({ sheetIndex: 0, delimiter: event.target.value as CsvDelimiter })
                  }
                >
                  {DELIMITERS.map((delimiter) => (
                    <option key={delimiter.key} value={delimiter.value}>
                      {t(`importer.file.delimiters.${delimiter.key}`)}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
            ) : null}
          </div>
          <p className="text-sm text-muted-foreground">
            {t("importer.file.headers", {
              headers: inspection.columns
                .map((column) => column.header || t("importer.mapping.untitled"))
                .join(" · "),
            })}
          </p>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="button" size="lg" disabled={pending || inspection === null} onClick={onContinue}>
          {t("importer.file.continue")}
        </Button>
        <Button type="button" size="lg" variant="ghost" disabled={pending} onClick={onBack}>
          {t("importer.file.back")}
        </Button>
      </div>
    </section>
  );
}

function resultLink(result: ApplyView): { href: string; label: string } {
  switch (result.kind) {
    case "supplier_price_list":
      return {
        href: result.supplierId ? `/admin/articulos?proveedor=${result.supplierId}` : "/admin/articulos",
        label: t("importer.result.links.supplier"),
      };
    case "customers":
    case "opening_account_balances":
      return { href: "/mostrador/clientes", label: t("importer.result.links.customers") };
    case "opening_stockpile":
      return { href: "/mostrador/acopios", label: t("importer.result.links.stockpiles") };
    default:
      return { href: "/admin/articulos", label: t("importer.result.links.articles") };
  }
}

function ResultStep({ result, onAnother }: { result: ApplyView; onAnother: () => void }) {
  const link = resultLink(result);
  const lines: string[] = [t("importer.result.applied", { count: result.applied })];
  if (result.unchanged > 0) lines.push(t("importer.result.unchanged", { count: result.unchanged }));
  if (result.skipped > 0) lines.push(t("importer.result.skipped", { count: result.skipped }));
  if (result.unmatched > 0) lines.push(t("importer.result.unmatched", { count: result.unmatched }));
  if (result.historyRows > 0) lines.push(t("importer.result.historyRows", { count: result.historyRows }));
  if (result.movements > 0) lines.push(t("importer.result.movements", { count: result.movements }));

  return (
    <section aria-live="polite" className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">
        {t("importer.result.title")} · {t(`import.kinds.${result.kind}`)}
      </h2>
      {result.applied === 0 ? <p className="text-sm">{t("importer.result.nothing")}</p> : null}
      <ul className="flex flex-col gap-1 text-sm">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Link href={link.href} className={buttonVariants({ size: "lg" })}>
          {link.label}
        </Link>
        <Button type="button" size="lg" variant="outline" onClick={onAnother}>
          {t("importer.result.another")}
        </Button>
      </div>
    </section>
  );
}

export function ImportWizard({
  suppliers,
}: {
  suppliers: readonly { id: number; legalName: string }[];
}) {
  const router = useRouter();
  const [step, setStep] = useState<Step>("kind");
  const [kind, setKind] = useState<ImportKind | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [inspection, setInspection] = useState<InspectionView | null>(null);
  const [settings, setSettings] = useState<MappingSettings>(EMPTY_SETTINGS);
  /** Fields the server asked a decimal separator for (beyond the ones detected as ambiguous). */
  const [askSeparator, setAskSeparator] = useState<string[]>([]);
  const [preview, setPreview] = useState<PreviewView | null>(null);
  const [abortOnErrors, setAbortOnErrors] = useState(false);
  /** Opening balances: replace balances that already have operations (part of the request). */
  const [replaceWithOperations, setReplaceWithOperations] = useState(false);
  const [result, setResult] = useState<ApplyView | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The last confirmation was refused because the preview is stale. */
  const [stale, setStale] = useState(false);
  const [pending, startTransition] = useTransition();
  /** Bumped when the wizard starts over, to remount the file step (clears the file input). */
  const [round, setRound] = useState(0);

  function reset() {
    setRound((current) => current + 1);
    setStep("kind");
    setKind(null);
    setFile(null);
    setInspection(null);
    setSettings(EMPTY_SETTINGS);
    setAskSeparator([]);
    setPreview(null);
    setAbortOnErrors(false);
    setReplaceWithOperations(false);
    setResult(null);
    setError(null);
    setStale(false);
  }

  function inspect(
    chosen: File,
    choice: { sheetIndex?: number; headerRow?: number; delimiter?: CsvDelimiter },
  ) {
    if (kind === null) return;
    setError(null);
    if (!ACCEPTED.test(chosen.name)) {
      setError(t("import.errors.unsupported_file_type"));
      return;
    }
    if (chosen.size > MAX_FILE_MB * 1024 * 1024) {
      setError(t("importer.file.tooLarge", { maxMb: MAX_FILE_MB }));
      return;
    }
    startTransition(async () => {
      const response = await inspectImportAction(formDataOf(chosen, { kind, ...choice }));
      if (!response.ok) {
        setError(response.error);
        return;
      }
      setFile(chosen);
      setInspection(response.inspection);
      // A new file or sheet: start from the suggestions again.
      setSettings((current) => ({
        ...EMPTY_SETTINGS,
        supplierId: current.supplierId,
        mapping: response.inspection.suggestedMapping,
      }));
      setAskSeparator([]);
      setPreview(null);
      setReplaceWithOperations(false);
    });
  }

  function params(extra: Partial<ImportParams> = {}): ImportParams | null {
    if (kind === null || inspection === null) return null;
    return {
      kind,
      sheetIndex: inspection.sheetIndex,
      headerRow: inspection.headerRowNumber,
      delimiter: inspection.delimiter ?? undefined,
      mapping: settings.mapping,
      costsIncludeVat: effectiveVat(kind, inspection, settings),
      decimalSeparators: settings.decimalSeparators,
      supplierId: settings.supplierId === "" ? null : Number(settings.supplierId),
      replaceWithOperations,
      ...extra,
    };
  }

  /** `replace` overrides the current choice (the checkbox calls this before the state settles). */
  function runPreview(replace: boolean = replaceWithOperations) {
    const values = params({ replaceWithOperations: replace });
    if (file === null || values === null) return;
    setError(null);
    setStale(false);
    startTransition(async () => {
      const response = await previewImportAction(formDataOf(file, values));
      if (!response.ok) {
        setError(response.error);
        return;
      }
      const missing = response.preview.needsDecimalSeparator.filter(
        (field) => settings.decimalSeparators[field] === undefined,
      );
      if (missing.length > 0) {
        // Some numbers cannot be read until the separator is chosen: stay on the mapping.
        setAskSeparator((current) => [...new Set([...current, ...missing])]);
        setStep("mapping");
        return;
      }
      // The "abort on errors" choice is kept: recomputing must not change it behind the user.
      setPreview(response.preview);
      setReplaceWithOperations(response.preview.summary.replaceWithOperations);
      setStep("preview");
    });
  }

  function confirm() {
    if (preview === null) return;
    // The confirmed request is exactly the previewed one (its fingerprint covers the option).
    const values = params({
      fingerprint: preview.fingerprint,
      abortOnErrors,
      replaceWithOperations: preview.summary.replaceWithOperations,
    });
    if (file === null || values === null) return;
    setError(null);
    setStale(false);
    startTransition(async () => {
      const response: ApplyResult = await applyImportAction(formDataOf(file, values));
      if (!response.ok) {
        setError(response.error);
        // Only a stale preview is fixed by recomputing; any other error keeps "Confirmar".
        setStale("stale" in response && response.stale === true);
        return;
      }
      setResult(response.result);
      setStep("result");
      router.refresh();
    });
  }

  const problems =
    kind !== null && inspection !== null
      ? mappingProblems(kind, inspection, settings, askSeparator)
      : [];

  return (
    <div className="flex flex-col gap-5 rounded-2xl p-4 ring-1 ring-foreground/10 md:p-6">
      <StepList current={step} />

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {step === "kind" ? (
        <KindStep
          onChoose={(chosen) => {
            setKind(chosen);
            setStep("file");
          }}
        />
      ) : null}

      {step === "file" && kind !== null ? (
        <FileStep
          key={`${round}-${inspection?.sheetIndex ?? ""}-${inspection?.headerRowNumber ?? ""}`}
          kind={kind}
          inspection={inspection}
          pending={pending}
          onFile={(chosen) => inspect(chosen, {})}
          onReread={(choice) => {
            if (file !== null) inspect(file, choice);
          }}
          onContinue={() => setStep("mapping")}
          onBack={reset}
        />
      ) : null}

      {step === "mapping" && kind !== null && inspection !== null ? (
        <MappingStep
          kind={kind}
          inspection={inspection}
          settings={settings}
          onChange={(patch) => {
            setSettings((current) => ({ ...current, ...patch }));
            setPreview(null);
          }}
          suppliers={suppliers}
          askSeparator={askSeparator}
          problems={problems}
          pending={pending}
          onPreview={() => runPreview()}
          onBack={() => setStep("file")}
        />
      ) : null}

      {step === "preview" && preview !== null ? (
        <PreviewStep
          key={preview.fingerprint}
          preview={preview}
          pending={pending}
          abortOnErrors={abortOnErrors}
          onAbortOnErrors={setAbortOnErrors}
          onReplaceWithOperations={(value) => {
            setReplaceWithOperations(value);
            runPreview(value);
          }}
          onConfirm={confirm}
          onRecompute={() => runPreview()}
          onBack={() => setStep("mapping")}
          stale={stale}
        />
      ) : null}

      {step === "result" && result !== null ? (
        <ResultStep
          result={result}
          onAnother={() => {
            reset();
            router.push(IMPORT_PATH);
          }}
        />
      ) : null}
    </div>
  );
}
