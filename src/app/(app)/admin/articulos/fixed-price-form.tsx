"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatDecimal } from "@/domain/money";
import { t } from "@/i18n/es";

import { saveFixedPrice } from "./actions";

type Props = {
  articleId: number;
  priceListId: number;
  priceListName: string;
  /** Current price without VAT (canonical decimal), or null when there is none yet. */
  price: string | null;
};

/** Inline editor of the price of an article in a `fixed` list. */
export function FixedPriceForm({ articleId, priceListId, priceListName, price }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const inputId = `fixed-price-${priceListId}`;

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("price") ?? "");
    startTransition(async () => {
      const result = await saveFixedPrice({ articleId, priceListId, price: value });
      if (result.ok) {
        setError(null);
        toast.success(result.changed ? t("prices.fixed.saved") : t("prices.fixed.unchanged"));
        router.refresh();
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col items-end gap-1" noValidate>
      <div className="flex items-center gap-2">
        <Input
          id={inputId}
          name="price"
          inputMode="decimal"
          // Remount when the saved price changes so the field shows the stored value.
          key={price ?? "none"}
          defaultValue={price === null ? "" : formatDecimal(price)}
          aria-label={t("prices.fixed.label", { list: priceListName })}
          aria-invalid={error ? true : undefined}
          autoComplete="off"
          className="h-8 w-32 text-right tabular-nums"
        />
        <Button type="submit" variant="outline" disabled={pending}>
          {pending ? t("prices.fixed.saving") : t("prices.fixed.save")}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  );
}
