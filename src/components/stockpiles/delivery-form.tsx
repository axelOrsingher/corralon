"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatQuantity, toDecimal, tryParseLocalizedDecimal } from "@/domain/money";
import { t } from "@/i18n/es";
import { unitName } from "@/lib/units";
import type { StockpileDeliveryFormInput, StockpileDeliveryResult } from "@/server/stockpile-delivery";

/** One article the customer can withdraw (no prices: the warehouse uses this form too, T18). */
export interface DeliverableArticle {
  articleId: number;
  code: string;
  description: string;
  unitCode: string;
  /** What can be delivered now, numeric string > 0. */
  available: string;
}

type LineState = "empty" | "ok" | "invalid" | "exceeds";

/** "1,5" or "1.5" -> Decimal state of one typed quantity against what is available. */
function lineState(text: string, available: string): LineState {
  if (text.trim() === "") return "empty";
  const value = tryParseLocalizedDecimal(text);
  if (value === null || value.isNegative() || value.decimalPlaces() > 3) return "invalid";
  if (value.isZero()) return "empty";
  return value.greaterThan(toDecimal(available)) ? "exceeds" : "ok";
}

/** Quantity as the input shows it ("12,5"). */
function inputText(quantity: string): string {
  return toDecimal(quantity).toFixed().replace(".", ",");
}

/**
 * A random id for the idempotency key. `crypto.randomUUID` only exists in secure contexts
 * (https or localhost); the counter or the warehouse phone may open the app by LAN IP over
 * http, where `getRandomValues` still works.
 */
function newRequestId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `delivery-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * "Entregar" form of a stockpile: one quantity per pending article (Enter submits; "Todo" per
 * line fills what is pending), notes, and the delivery note link once issued. The limit is
 * validated here for feedback and again on the server under the customer lock. `action` is the
 * area's own server action (counter or warehouse), see src/server/stockpile-delivery.ts.
 */
export function StockpileDeliveryForm({
  customerId,
  articles,
  action,
}: {
  customerId: number;
  articles: readonly DeliverableArticle[];
  action: (input: StockpileDeliveryFormInput) => Promise<StockpileDeliveryResult>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [quantities, setQuantities] = useState<Record<number, string>>({});
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<{ number: string; pdfPath: string; warnings: string[] } | null>(null);
  // Idempotency key of the delivery being typed: a double submit (or a retry after a timeout)
  // sends the same one and gets the first delivery note back. New after each success.
  const [clientRequestId, setClientRequestId] = useState(newRequestId);

  const states = articles.map((article) => lineState(quantities[article.articleId] ?? "", article.available));
  const lines = articles.filter((_, index) => states[index] === "ok");

  function setLine(articleId: number, value: string) {
    setQuantities((current) => ({ ...current, [articleId]: value }));
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const exceeded = articles.findIndex((_, index) => states[index] === "exceeds");
    if (exceeded >= 0) {
      const article = articles[exceeded]!;
      setError(t("stockpiles.deliver.exceeds", { code: article.code, quantity: formatQuantity(article.available) }));
      return;
    }
    if (states.includes("invalid")) {
      setError(t("stockpiles.deliver.invalid"));
      return;
    }
    if (lines.length === 0) {
      setError(t("stockpiles.deliver.nothing"));
      return;
    }
    startTransition(async () => {
      const result = await action({
        customerId,
        items: lines.map((article) => ({ articleId: article.articleId, quantity: quantities[article.articleId]!.trim() })),
        notes: notes.trim() === "" ? undefined : notes,
        clientRequestId,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (result.reused) toast.info(t("stockpiles.deliver.reused", { number: result.number }));
      else toast.success(t("stockpiles.deliver.done", { number: result.number }));
      for (const warning of result.warnings) toast.warning(warning);
      setIssued({ number: result.number, pdfPath: result.pdfPath, warnings: result.warnings });
      setClientRequestId(newRequestId());
      setQuantities({});
      setNotes("");
      router.refresh();
    });
  }

  // Nothing left to withdraw. Rendered here (not by the page) so the link to the delivery note
  // just issued survives the refresh that follows withdrawing everything (T21, bug 1).
  if (articles.length === 0) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">{t("stockpiles.detail.nothing")}</p>
        {issued ? (
          <a href={issued.pdfPath} target="_blank" rel="noopener" className="text-sm font-medium underline underline-offset-4">
            {t("stockpiles.deliver.pdf")} · {issued.number}
          </a>
        ) : null}
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
      <p className="text-sm text-muted-foreground">{t("stockpiles.deliver.hint")}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() =>
            setQuantities(Object.fromEntries(articles.map((article) => [article.articleId, inputText(article.available)])))
          }
        >
          {t("stockpiles.deliver.allLines")}
        </Button>
        <Button type="button" variant="ghost" disabled={pending} onClick={() => setQuantities({})}>
          {t("stockpiles.deliver.clear")}
        </Button>
      </div>
      <ul className="flex flex-col divide-y rounded-xl ring-1 ring-foreground/10">
        {articles.map((article, index) => {
          const state = states[index]!;
          const id = `stockpile-qty-${article.articleId}`;
          return (
            <li key={article.articleId} className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3">
              <label htmlFor={id} className="min-w-0 flex-1 basis-56">
                <span className="block font-medium">
                  <span className="tabular-nums text-muted-foreground">{article.code}</span> {article.description}
                </span>
                <span className="text-sm text-muted-foreground">
                  {t("stockpiles.deliver.available", {
                    quantity: formatQuantity(article.available),
                    unit: unitName(article.unitCode, article.available),
                  })}
                </span>
              </label>
              <div className="flex items-center gap-2">
                <Input
                  id={id}
                  inputMode="decimal"
                  autoComplete="off"
                  aria-label={t("stockpiles.deliver.quantity", { code: article.code })}
                  aria-invalid={state === "invalid" || state === "exceeds" ? true : undefined}
                  value={quantities[article.articleId] ?? ""}
                  onChange={(event) => setLine(article.articleId, event.target.value)}
                  disabled={pending}
                  className="h-10 w-28 text-right tabular-nums"
                  {...(index === 0 ? { autoFocus: true } : {})}
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending}
                  onClick={() => setLine(article.articleId, inputText(article.available))}
                >
                  {t("stockpiles.deliver.all")}
                </Button>
              </div>
              {state === "exceeds" ? (
                <p className="basis-full text-sm text-destructive">
                  {t("stockpiles.deliver.exceeds", { code: article.code, quantity: formatQuantity(article.available) })}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-muted-foreground">{t("stockpiles.deliver.notes")}</span>
        <Input
          value={notes}
          maxLength={1000}
          onChange={(event) => setNotes(event.target.value)}
          placeholder={t("stockpiles.deliver.notesPlaceholder")}
          disabled={pending}
          className="h-10"
        />
      </label>
      {error ? (
        <p role="alert" className="text-sm font-medium text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="lg" disabled={pending}>
          {pending ? t("stockpiles.deliver.submitting") : t("stockpiles.deliver.submit")}
        </Button>
        {issued ? (
          <a href={issued.pdfPath} target="_blank" rel="noopener" className="text-sm font-medium underline underline-offset-4">
            {t("stockpiles.deliver.pdf")} · {issued.number}
          </a>
        ) : null}
      </div>
    </form>
  );
}
