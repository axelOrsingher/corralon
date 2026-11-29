"use client";

import { FormField, NativeSelect } from "@/components/form/field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  IMPORT_REQUIRE_ONE_OF,
  type ImportFieldSpec,
  type ImportKind,
  importFields,
  NUMERIC_FIELD_TYPES,
  suggestOptions,
  validateMapping,
} from "@/domain/import";
import type { DecimalSeparator } from "@/domain/money";
import { t } from "@/i18n/es";

import { joinWithAnd } from "./preview-view";
import type { InspectionView } from "./view-types";

/** What the user decides on the mapping screen. */
export interface MappingSettings {
  /** Field key -> column index. */
  mapping: Record<string, number>;
  /** Null = not answered: the title of the cost column decides, if it says anything. */
  vatAnswer: boolean | null;
  decimalSeparators: Record<string, DecimalSeparator>;
  /** Supplier price lists. "" = not chosen. */
  supplierId: string;
}

function label(spec: ImportFieldSpec): string {
  return t(spec.labelKey);
}

/** The VAT answer the import uses: what the user chose, else what the cost title says. */
export function effectiveVat(
  kind: ImportKind,
  inspection: InspectionView,
  settings: MappingSettings,
): boolean | null {
  if (settings.vatAnswer !== null) return settings.vatAnswer;
  const headers = inspection.columns.map((column) => column.header);
  return suggestOptions(kind, headers, settings.mapping).costsIncludeVat;
}

function costSpec(kind: ImportKind): ImportFieldSpec | undefined {
  return importFields(kind).find((spec) => spec.type === "cost");
}

/** Mapped numeric fields whose decimal separator the user has to choose. */
export function separatorFields(
  kind: ImportKind,
  inspection: InspectionView,
  settings: MappingSettings,
  askSeparator: readonly string[],
): ImportFieldSpec[] {
  return importFields(kind).filter((spec) => {
    if (!(NUMERIC_FIELD_TYPES as readonly string[]).includes(spec.type)) return false;
    const column = settings.mapping[spec.key];
    if (column === undefined) return false;
    return inspection.columns[column]?.ambiguousDecimal === true || askSeparator.includes(spec.key);
  });
}

/** Everything that stops the preview, as Spanish sentences. Empty = ready. */
export function mappingProblems(
  kind: ImportKind,
  inspection: InspectionView,
  settings: MappingSettings,
  askSeparator: readonly string[],
): string[] {
  const specs = importFields(kind);
  const names = (keys: readonly string[]) =>
    keys.map((key) => {
      const spec = specs.find((candidate) => candidate.key === key);
      return spec ? label(spec) : key;
    });
  const result = validateMapping(kind, settings.mapping);
  const problems: string[] = [];
  if (result.missingRequired.length > 0) {
    problems.push(
      t("importer.mapping.missingRequired", { fields: names(result.missingRequired).join(", ") }),
    );
  }
  for (const group of result.missingOneOf) {
    problems.push(t("importer.mapping.missingOneOf", { fields: names(group).join(", ") }));
  }
  for (const group of result.sameColumn) {
    problems.push(t("importer.mapping.sameColumn", { fields: joinWithAnd(names(group)) }));
  }
  if (kind === "supplier_price_list" && settings.supplierId === "") {
    problems.push(t("domainErrors.import_supplier_required"));
  }
  const cost = costSpec(kind);
  if (
    cost !== undefined &&
    settings.mapping[cost.key] !== undefined &&
    effectiveVat(kind, inspection, settings) === null
  ) {
    problems.push(t("domainErrors.import_vat_question_required"));
  }
  for (const spec of separatorFields(kind, inspection, settings, askSeparator)) {
    if (settings.decimalSeparators[spec.key] === undefined) {
      problems.push(t("domainErrors.import_decimal_separator_required", { field: label(spec) }));
    }
  }
  return problems;
}

function columnName(inspection: InspectionView, index: number): string {
  const column = inspection.columns[index];
  if (column === undefined) return "";
  return t("importer.mapping.columnOption", {
    letter: column.letter,
    header: column.header || t("importer.mapping.untitled"),
  });
}

function Samples({ samples }: { samples: readonly string[] }) {
  if (samples.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="text-xs text-muted-foreground" title={samples.join(" · ")}>
      {samples.join(" · ")}
    </span>
  );
}

function RadioOption({
  name,
  checked,
  onChange,
  children,
}: {
  name: string;
  checked: boolean;
  onChange: () => void;
  children: React.ReactNode;
}) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="radio" name={name} checked={checked} onChange={onChange} className="mt-0.5" />
      <span>{children}</span>
    </label>
  );
}

export function MappingStep({
  kind,
  inspection,
  settings,
  onChange,
  suppliers,
  askSeparator,
  problems,
  pending,
  onPreview,
  onBack,
}: {
  kind: ImportKind;
  inspection: InspectionView;
  settings: MappingSettings;
  onChange: (patch: Partial<MappingSettings>) => void;
  suppliers: readonly { id: number; legalName: string }[];
  askSeparator: readonly string[];
  problems: readonly string[];
  pending: boolean;
  onPreview: () => void;
  onBack: () => void;
}) {
  const specs = importFields(kind);
  const oneOf = new Set<string>((IMPORT_REQUIRE_ONE_OF[kind] ?? []).flat());
  const cost = costSpec(kind);
  const costColumn = cost === undefined ? undefined : settings.mapping[cost.key];
  const suggestedVat =
    costColumn === undefined
      ? null
      : suggestOptions(
          kind,
          inspection.columns.map((column) => column.header),
          settings.mapping,
        ).costsIncludeVat;
  const vat = effectiveVat(kind, inspection, settings);
  const separators = separatorFields(kind, inspection, settings, askSeparator);

  function setColumn(key: string, value: string) {
    const mapping = { ...settings.mapping };
    if (value === "") delete mapping[key];
    else mapping[key] = Number(value);
    onChange({ mapping });
  }

  return (
    <section className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold">
          {t(`import.kinds.${kind}`)} · {t("importer.mapping.title")}
        </h2>
        <p className="text-sm text-muted-foreground">{t("importer.mapping.hint")}</p>
      </div>

      {kind === "supplier_price_list" ? (
        <FormField htmlFor="import-supplier" label={t("importer.mapping.supplier")} className="max-w-md">
          <NativeSelect
            id="import-supplier"
            value={settings.supplierId}
            onChange={(event) => onChange({ supplierId: event.target.value })}
            aria-invalid={settings.supplierId === "" ? true : undefined}
          >
            <option value="">{t("importer.mapping.chooseSupplier")}</option>
            {suppliers.map((supplier) => (
              <option key={supplier.id} value={supplier.id}>
                {supplier.legalName}
              </option>
            ))}
          </NativeSelect>
        </FormField>
      ) : null}

      <div className="rounded-xl ring-1 ring-foreground/10">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("importer.mapping.field")}</TableHead>
              <TableHead>{t("importer.mapping.column")}</TableHead>
              <TableHead>{t("importer.mapping.samples")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {specs.map((spec) => {
              const column = settings.mapping[spec.key];
              const id = `map-${spec.key}`;
              return (
                <TableRow key={spec.key}>
                  <TableCell className="whitespace-normal">
                    <label htmlFor={id} className="font-medium">
                      {label(spec)}
                    </label>
                    {spec.required ? (
                      <Badge variant="secondary" className="ml-2">
                        {t("importer.mapping.required")}
                      </Badge>
                    ) : oneOf.has(spec.key) ? (
                      <Badge variant="outline" className="ml-2">
                        {t("importer.mapping.oneOf")}
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell className="min-w-56">
                    <NativeSelect
                      id={id}
                      value={column === undefined ? "" : String(column)}
                      onChange={(event) => setColumn(spec.key, event.target.value)}
                      aria-invalid={spec.required && column === undefined ? true : undefined}
                    >
                      <option value="">{t("importer.mapping.unassigned")}</option>
                      {inspection.columns.map((candidate) => (
                        <option key={candidate.index} value={candidate.index}>
                          {columnName(inspection, candidate.index)}
                        </option>
                      ))}
                    </NativeSelect>
                  </TableCell>
                  <TableCell className="max-w-80 truncate">
                    {column === undefined ? null : (
                      <Samples samples={inspection.columns[column]?.samples ?? []} />
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      {cost !== undefined && costColumn !== undefined ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">{t("importer.mapping.vatQuestion")}</legend>
          <RadioOption
            name="costs-include-vat"
            checked={vat === false}
            onChange={() => onChange({ vatAnswer: false })}
          >
            {t("importer.mapping.vatNo")}
          </RadioOption>
          <RadioOption
            name="costs-include-vat"
            checked={vat === true}
            onChange={() => onChange({ vatAnswer: true })}
          >
            {t("importer.mapping.vatYes")}
          </RadioOption>
          <p className="text-xs text-muted-foreground">
            {suggestedVat === null
              ? t("importer.mapping.vatUnknown")
              : t("importer.mapping.vatSuggested", {
                  header: inspection.columns[costColumn]?.header ?? "",
                })}
          </p>
        </fieldset>
      ) : null}

      {separators.map((spec) => {
        const column = inspection.columns[settings.mapping[spec.key] ?? -1];
        const name = `decimal-${spec.key}`;
        const choose = (separator: DecimalSeparator) =>
          onChange({ decimalSeparators: { ...settings.decimalSeparators, [spec.key]: separator } });
        return (
          <fieldset key={spec.key} className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">
              {t("importer.mapping.decimalQuestion", { header: column?.header || label(spec) })}
            </legend>
            <RadioOption
              name={name}
              checked={settings.decimalSeparators[spec.key] === ","}
              onChange={() => choose(",")}
            >
              {t("importer.mapping.decimalComma")}
            </RadioOption>
            <RadioOption
              name={name}
              checked={settings.decimalSeparators[spec.key] === "."}
              onChange={() => choose(".")}
            >
              {t("importer.mapping.decimalDot")}
            </RadioOption>
            <p className="text-xs text-muted-foreground">
              {t("importer.mapping.decimalSamples", { samples: (column?.samples ?? []).join(" · ") })}
            </p>
          </fieldset>
        );
      })}

      {problems.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm text-destructive">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="button" size="lg" onClick={onPreview} disabled={pending || problems.length > 0}>
          {pending ? t("importer.mapping.previewing") : t("importer.mapping.preview")}
        </Button>
        <Button type="button" size="lg" variant="ghost" onClick={onBack} disabled={pending}>
          {t("importer.file.back")}
        </Button>
      </div>

      <details className="text-sm">
        <summary className="cursor-pointer font-medium">{t("importer.mapping.fileColumns")}</summary>
        <div className="mt-2 rounded-xl ring-1 ring-foreground/10">
          <Table>
            <TableBody>
              {inspection.columns.map((column) => (
                <TableRow key={column.index}>
                  <TableCell className="w-0 font-mono text-xs">{column.letter}</TableCell>
                  <TableCell className="font-medium">
                    {column.header || t("importer.mapping.untitled")}
                  </TableCell>
                  <TableCell className="max-w-96 truncate">
                    <Samples samples={column.samples} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </details>
    </section>
  );
}
