"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { FormField, NativeSelect } from "@/components/form/field";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatDecimal, formatPercentage } from "@/domain/money";
import { VAT_RATES, type VatRate } from "@/domain/types";
import { t } from "@/i18n/es";
import type { ActionFailure } from "@/lib/action-result";

import { type ArticleField, saveArticle } from "./actions";

export type ArticleFormValues = {
  id: number;
  code: string;
  description: string;
  unitId: number;
  categoryId: number | null;
  supplierId: number | null;
  supplierCode: string;
  vatRate: VatRate;
  /** Canonical decimal ("8300.00"). */
  cost: string;
  active: boolean;
};

type Props = {
  /** Undefined = new article. */
  article?: ArticleFormValues;
  units: readonly { id: number; code: string; name: string }[];
  categories: readonly { id: number; label: string }[];
  suppliers: readonly { id: number; legalName: string }[];
  /** Where "Cancelar" goes. */
  cancelHref: string;
};

/** Unit preselected for a new article: "u" (unidad) when it exists, else the first one. */
function defaultUnitId(units: Props["units"]): number | undefined {
  return (units.find((unit) => unit.code === "u") ?? units[0])?.id;
}


export function ArticleForm({ article, units, categories, suppliers, cancelHref }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [failure, setFailure] = useState<ActionFailure<ArticleField> | null>(null);
  const invalid = (field: ArticleField) => (failure?.field === field ? true : undefined);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(async () => {
      const result = await saveArticle(article?.id ?? null, formData);
      if (result.ok) {
        toast.success(t("articles.saved"));
        router.push(`/admin/articulos/${result.id}`);
      } else {
        setFailure(result);
      }
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
      <div className="grid gap-5 sm:grid-cols-[12rem_1fr]">
        <FormField htmlFor="code" label={t("articles.form.code")} hint={t("articles.form.codeHint")}>
          <Input
            id="code"
            name="code"
            defaultValue={article?.code ?? ""}
            maxLength={40}
            required
            autoFocus
            autoComplete="off"
            aria-invalid={invalid("code")}
            className="h-9 font-mono uppercase"
          />
        </FormField>
        <FormField htmlFor="description" label={t("articles.form.description")}>
          <Input
            id="description"
            name="description"
            defaultValue={article?.description ?? ""}
            maxLength={200}
            required
            autoComplete="off"
            aria-invalid={invalid("description")}
            className="h-9"
          />
        </FormField>
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <FormField htmlFor="unitId" label={t("articles.form.unit")}>
          <NativeSelect
            id="unitId"
            name="unitId"
            defaultValue={article?.unitId ?? defaultUnitId(units) ?? ""}
            aria-invalid={invalid("unitId")}
          >
            {units.map((unit) => (
              <option key={unit.id} value={unit.id}>
                {unit.name}
              </option>
            ))}
          </NativeSelect>
        </FormField>
        <FormField htmlFor="categoryId" label={t("articles.form.category")}>
          <NativeSelect
            id="categoryId"
            name="categoryId"
            defaultValue={article?.categoryId ?? ""}
            aria-invalid={invalid("categoryId")}
          >
            <option value="">{t("articles.form.noCategory")}</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.label}
              </option>
            ))}
          </NativeSelect>
        </FormField>
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <FormField htmlFor="supplierId" label={t("articles.form.supplier")}>
          <NativeSelect
            id="supplierId"
            name="supplierId"
            defaultValue={article?.supplierId ?? ""}
            aria-invalid={invalid("supplierId")}
          >
            <option value="">{t("articles.form.noSupplier")}</option>
            {suppliers.map((supplier) => (
              <option key={supplier.id} value={supplier.id}>
                {supplier.legalName}
              </option>
            ))}
          </NativeSelect>
        </FormField>
        <FormField
          htmlFor="supplierCode"
          label={t("articles.form.supplierCode")}
          hint={t("articles.form.supplierCodeHint")}
        >
          <Input
            id="supplierCode"
            name="supplierCode"
            defaultValue={article?.supplierCode ?? ""}
            maxLength={60}
            autoComplete="off"
            className="h-9 font-mono"
          />
        </FormField>
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <FormField
          htmlFor="cost"
          label={t("articles.form.cost")}
          hint={article ? t("articles.form.costHintEdit") : t("articles.form.costHintNew")}
        >
          <Input
            id="cost"
            name="cost"
            inputMode="decimal"
            defaultValue={article ? formatDecimal(article.cost) : ""}
            required
            autoComplete="off"
            aria-invalid={invalid("cost")}
            className="h-9 text-right tabular-nums"
          />
        </FormField>
        <FormField htmlFor="vatRate" label={t("articles.form.vatRate")}>
          <NativeSelect
            id="vatRate"
            name="vatRate"
            defaultValue={article?.vatRate ?? "21"}
            aria-invalid={invalid("vatRate")}
          >
            {VAT_RATES.map((rate) => (
              <option key={rate} value={rate}>
                {formatPercentage(rate)}
              </option>
            ))}
          </NativeSelect>
        </FormField>
      </div>

      {article ? (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="active"
            defaultChecked={article.active}
            className="size-4"
          />
          {t("articles.form.active")}
        </label>
      ) : null}

      {failure ? (
        <p role="alert" className="text-sm text-destructive">
          {failure.error}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="lg" disabled={pending}>
          {pending ? t("articles.form.saving") : t("articles.form.save")}
        </Button>
        <Link href={cancelHref} className={buttonVariants({ variant: "ghost", size: "lg" })}>
          {t("articles.form.cancel")}
        </Link>
      </div>
    </form>
  );
}
