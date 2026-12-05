"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { FormField, NativeSelect } from "@/components/form/field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatMoney, formatPercentage } from "@/domain/money";
import { t } from "@/i18n/es";
import type { ActionFailure } from "@/lib/action-result";

import {
  applyBulkIncreaseAction,
  type BulkIncreaseField,
  type BulkIncreaseFormValues,
  type BulkPreviewData,
  previewBulkIncreaseAction,
} from "./actions";

type Props = {
  categories: readonly { id: number; label: string }[];
  suppliers: readonly { id: number; legalName: string }[];
  /** Lists whose prices are typed by hand: the only ones a percentage can be applied to directly. */
  fixedLists: readonly { id: number; name: string }[];
};

const INITIAL_VALUES: BulkIncreaseFormValues = {
  percentage: "",
  target: "cost",
  supplierId: "",
  categoryId: "",
};

/** Old value over new value; a value that does not change is shown once, muted. */
function BeforeAfter({ before, after }: { before: string | null; after: string | null }) {
  if (after === null) {
    return <span className="text-muted-foreground">{t("articles.noValue")}</span>;
  }
  if (before === after) {
    return <span className="text-muted-foreground">{formatMoney(after)}</span>;
  }
  return (
    <>
      <div className="text-xs text-muted-foreground line-through">
        {before === null ? t("articles.noValue") : formatMoney(before)}
      </div>
      <div className="font-medium">{formatMoney(after)}</div>
    </>
  );
}

export function BulkIncreaseForm({ categories, suppliers, fixedLists }: Props) {
  const router = useRouter();
  const [values, setValues] = useState<BulkIncreaseFormValues>(INITIAL_VALUES);
  /** The preview on screen and the exact form values it was computed from. */
  const [previewed, setPreviewed] = useState<{
    values: BulkIncreaseFormValues;
    preview: BulkPreviewData;
  } | null>(null);
  const [failure, setFailure] = useState<ActionFailure<BulkIncreaseField> | null>(null);
  /** What the last apply changed, kept on screen until the next edit (T21). */
  const [applied, setApplied] = useState<{ changed: number; href: string } | null>(null);
  const [previewing, startPreview] = useTransition();
  const [applying, startApply] = useTransition();
  const busy = previewing || applying;
  const invalid = (field: BulkIncreaseField) => (failure?.field === field ? true : undefined);

  // Any edit discards the preview: what gets confirmed is always what is on screen.
  function change(patch: Partial<BulkIncreaseFormValues>) {
    setValues((current) => ({ ...current, ...patch }));
    setPreviewed(null);
    setFailure(null);
    setApplied(null);
  }

  function preview(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitted = values;
    startPreview(async () => {
      const result = await previewBulkIncreaseAction(submitted);
      if (result.ok) {
        setFailure(null);
        setPreviewed({ values: submitted, preview: result.preview });
      } else {
        setPreviewed(null);
        setFailure(result);
      }
    });
  }

  function apply() {
    if (previewed === null) return;
    const confirmed = previewed.values;
    // The service refuses to apply when the data changed since this preview was computed.
    const fingerprint = previewed.preview.fingerprint;
    startApply(async () => {
      const result = await applyBulkIncreaseAction(confirmed, fingerprint);
      if (result.ok) {
        const { changed } = result.totals;
        toast.success(
          changed === 0
            ? t("prices.bulk.appliedNone")
            : changed === 1
              ? t("prices.bulk.appliedOne")
              : t("prices.bulk.applied", { count: changed }),
        );
        setPreviewed(null);
        setValues((current) => ({ ...current, percentage: "" }));
        const search = new URLSearchParams();
        if (confirmed.supplierId) search.set("proveedor", confirmed.supplierId);
        if (confirmed.categoryId) search.set("rubro", confirmed.categoryId);
        setApplied({ changed, href: search.size > 0 ? `/admin/articulos?${search}` : "/admin/articulos" });
        router.refresh();
      } else {
        // Whatever failed (typically a stale preview), what is on screen can no longer be
        // confirmed: the user previews again.
        setPreviewed(null);
        setFailure(result);
      }
    });
  }

  const data = previewed?.preview ?? null;

  return (
    <div className="flex flex-col gap-6">
      <form onSubmit={preview} className="flex flex-col gap-5" noValidate>
        {/* "Aplicar a" names a list ("Precio fijo de la lista …"): its column is the widest. */}
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-[minmax(8rem,10rem)_minmax(18rem,1.5fr)_minmax(12rem,1fr)_minmax(12rem,1fr)]">
          <FormField
            htmlFor="percentage"
            label={t("prices.bulk.percentage")}
            hint={t("prices.bulk.percentageHint")}
          >
            <div className="flex items-center gap-2">
              <Input
                id="percentage"
                name="percentage"
                inputMode="decimal"
                value={values.percentage}
                onChange={(event) => change({ percentage: event.target.value })}
                required
                autoFocus
                autoComplete="off"
                aria-invalid={invalid("percentage")}
                className="h-9 text-right tabular-nums"
              />
              <span className="text-sm text-muted-foreground">%</span>
            </div>
          </FormField>
          <FormField htmlFor="target" label={t("prices.bulk.target")}>
            <NativeSelect
              id="target"
              name="target"
              value={values.target}
              onChange={(event) => change({ target: event.target.value })}
              aria-invalid={invalid("target")}
            >
              <option value="cost">{t("prices.bulk.targetCost")}</option>
              {fixedLists.map((list) => (
                <option key={list.id} value={`list:${list.id}`}>
                  {t("prices.bulk.targetList", { list: list.name })}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          <FormField htmlFor="supplierId" label={t("prices.bulk.supplier")}>
            <NativeSelect
              id="supplierId"
              name="supplierId"
              value={values.supplierId}
              onChange={(event) => change({ supplierId: event.target.value })}
            >
              <option value="">{t("prices.bulk.allSuppliers")}</option>
              {suppliers.map((supplier) => (
                <option key={supplier.id} value={supplier.id}>
                  {supplier.legalName}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          <FormField
            htmlFor="categoryId"
            label={t("prices.bulk.category")}
            hint={t("prices.bulk.categoryHint")}
          >
            <NativeSelect
              id="categoryId"
              name="categoryId"
              value={values.categoryId}
              onChange={(event) => change({ categoryId: event.target.value })}
            >
              <option value="">{t("prices.bulk.allCategories")}</option>
              {categories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.label}
                </option>
              ))}
            </NativeSelect>
          </FormField>
        </div>

        {failure ? (
          <p role="alert" className="text-sm text-destructive">
            {failure.error}
          </p>
        ) : null}

        <div>
          <Button type="submit" size="lg" variant={data ? "outline" : "default"} disabled={busy}>
            {previewing ? t("prices.bulk.previewing") : t("prices.bulk.preview")}
          </Button>
        </div>
      </form>

      {applied ? (
        <section
          role="status"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-950 ring-1 ring-emerald-200"
        >
          <span className="font-medium">
            {applied.changed === 0
              ? t("prices.bulk.appliedNone")
              : applied.changed === 1
                ? t("prices.bulk.appliedOne")
                : t("prices.bulk.applied", { count: applied.changed })}
          </span>
          <span>{t("prices.bulk.appliedHistory")}</span>
          <Link href={applied.href} className="font-medium underline underline-offset-4">
            {t("prices.bulk.appliedLink")}
          </Link>
        </section>
      ) : null}

      {data && previewed ? (
        <section aria-live="polite" className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">
            {t("prices.bulk.previewTitle", {
              percentage: formatPercentage(data.percentage, { signed: true }),
            })}
          </h2>

          <ul className="flex flex-col gap-1 text-sm">
            {data.totals.articles === 0 ? (
              <li>{t("prices.bulk.noArticles")}</li>
            ) : (
              <li className="font-medium">
                {t("prices.bulk.summary", {
                  changed: data.totals.changed,
                  articles: data.totals.articles,
                })}
              </li>
            )}
            {data.totals.articles > 0 && data.totals.changed === 0 ? (
              <li>{t("prices.bulk.nothingToChange")}</li>
            ) : null}
            {data.totals.unchanged > 0 && data.totals.changed > 0 ? (
              <li className="text-muted-foreground">
                {t("prices.bulk.unchanged", { count: data.totals.unchanged })}
              </li>
            ) : null}
            {data.totals.withoutPrice > 0 ? (
              <li className="text-muted-foreground">
                {t("prices.bulk.withoutPrice", { count: data.totals.withoutPrice })}
              </li>
            ) : null}
            {previewed.values.supplierId === "" && previewed.values.categoryId === "" ? (
              <li className="font-medium text-destructive">{t("prices.bulk.noFilters")}</li>
            ) : null}
          </ul>

          {data.rows.length > 0 ? (
            <div className="rounded-xl ring-1 ring-foreground/10">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("articles.columns.code")}</TableHead>
                    <TableHead>{t("articles.columns.description")}</TableHead>
                    {data.showsCost ? (
                      <TableHead className="text-right">{t("articles.columns.cost")}</TableHead>
                    ) : null}
                    {data.lists.map((list) => (
                      <TableHead key={list.id} className="text-right">
                        {list.name}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.rows.map((row) => (
                    <TableRow key={row.articleId} className="align-top">
                      <TableCell className="font-mono text-xs">{row.code}</TableCell>
                      <TableCell className="max-w-96 min-w-56 whitespace-normal">
                        {row.description}
                      </TableCell>
                      {data.showsCost ? (
                        <TableCell className="text-right tabular-nums">
                          <BeforeAfter before={row.oldCost} after={row.newCost} />
                        </TableCell>
                      ) : null}
                      {data.lists.map((list) => {
                        const price = row.prices.find((entry) => entry.priceListId === list.id);
                        return (
                          <TableCell key={list.id} className="text-right tabular-nums">
                            <BeforeAfter
                              before={price?.oldPrice ?? null}
                              after={price?.newPrice ?? null}
                            />
                          </TableCell>
                        );
                      })}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : null}

          {data.rows.length < data.totals.articles ? (
            <p className="text-sm text-muted-foreground">
              {t("prices.bulk.showing", { shown: data.rows.length, total: data.totals.articles })}
            </p>
          ) : null}

          {data.totals.changed > 0 ? (
            <div className="flex flex-col gap-2">
              <p className="text-sm text-muted-foreground">
                {t("articles.vatNoteShort")} {t("prices.bulk.recomputed")}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="lg" onClick={apply} disabled={busy}>
                  {applying
                    ? t("prices.bulk.applying")
                    : data.totals.changed === 1
                      ? t("prices.bulk.confirmOne")
                      : t("prices.bulk.confirm", { count: data.totals.changed })}
                </Button>
                <Button
                  type="button"
                  size="lg"
                  variant="ghost"
                  onClick={() => setPreviewed(null)}
                  disabled={busy}
                >
                  {t("prices.bulk.discard")}
                </Button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
