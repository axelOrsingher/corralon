import Link from "next/link";

import {
  DocumentEditor,
  type EditorInitial,
  type EditorTarget,
} from "@/components/documents/document-editor";
import { type EditorLine, conventionFor, formatQuantityText } from "@/components/documents/editor-state";
import { buttonVariants } from "@/components/ui/button";
import { isConversionAllowed } from "@/domain/document-conversion";
import { formatDecimal, toDecimal } from "@/domain/money";
import { unitPriceWithVat } from "@/domain/totals";
import { t } from "@/i18n/es";
import { firstValue, parseRouteId } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import type { Db } from "@/server/db/types";
import {
  findSaleOfDraft,
  getCounterArticles,
  getCounterCustomer,
  getDraftPriceSources,
  getGenericCustomer,
} from "@/server/services/counter";
import { documentLabel, getConversionStatus, getDocument } from "@/server/services/documents";

import { DOCUMENTS_BASE_PATH, documentPath } from "../comprobantes/paths";

function Problem({ text, backHref }: { text: string; backHref: string }) {
  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 md:p-8">
      <h1 className="text-2xl font-semibold tracking-tight">{t("nav.items.newDocument")}</h1>
      <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
        {text}
      </p>
      <div>
        <Link href={backHref} className={buttonVariants({ variant: "outline", size: "lg" })}>
          {t("counter.back")}
        </Link>
      </div>
    </main>
  );
}

function discountText(discountPct: string): string {
  return toDecimal(discountPct).isZero() ? "" : formatDecimal(discountPct, 2, { trimZeros: true });
}

type Loaded = { ok: true; initial: EditorInitial } | { ok: false; text: string; backHref: string };

async function loadDraft(db: Db, draftId: number): Promise<Loaded> {
  const draft = await getDocument(db, draftId);
  if (draft === null || draft.type !== "quote" || draft.status !== "draft" || draft.originId !== null) {
    return { ok: false, text: t("counter.errors.notAnEditableDraft"), backHref: DOCUMENTS_BASE_PATH };
  }
  // A draft already sold from the editor (its deletion failed): it is not invoiced again.
  const sold = await findSaleOfDraft(db, draft.id);
  if (sold !== null) {
    return { ok: false, text: t("counter.errors.draftAlreadySold", { label: documentLabel(sold) }), backHref: documentPath(sold.id) };
  }
  const customer = await getCounterCustomer(db, draft.customerId);
  if (customer === null) return { ok: false, text: t("domainErrors.customer_not_found"), backHref: DOCUMENTS_BASE_PATH };
  const articles = new Map(
    (await getCounterArticles(db, { articleIds: draft.items.map((item) => item.articleId), customerId: customer.id })).map(
      (article) => [article.id, article],
    ),
  );
  const sources = (await getDraftPriceSources(db, draft.id)) ?? [];
  const convention = conventionFor(customer.invoiceLetter);
  const lines: Omit<EditorLine, "key">[] = draft.items.map((item, index) => {
    const article = articles.get(item.articleId);
    const manual = sources[index] === "manual";
    const shown = convention === "gross" ? unitPriceWithVat(item.unitPrice, item.vatRate) : item.unitPrice;
    return {
      article: {
        id: item.articleId,
        code: item.articleCode,
        description: item.description,
        unitCode: item.unitCode,
        vatRate: item.vatRate,
        listPrice: article?.price ?? null,
        stock: article?.stock ?? "0.000",
      },
      quantityText: formatQuantityText(toDecimal(item.quantity)),
      discountText: discountText(item.discountPct),
      priceText: manual ? formatDecimal(shown, 2) : null,
    };
  });
  return {
    ok: true,
    initial: { customer, mode: "free", draftId: draft.id, origin: null, lines, notes: draft.notes ?? "", focus: "article" },
  };
}

async function loadOrigin(db: Db, originId: number, targetParam: string): Promise<Loaded> {
  const origin = await getDocument(db, originId);
  if (origin === null) return { ok: false, text: t("domainErrors.document_not_found"), backHref: DOCUMENTS_BASE_PATH };
  const back = documentPath(origin.id);
  const allowed: EditorTarget[] = (["invoice", "delivery_note"] as const).filter((target) =>
    isConversionAllowed(origin.type, origin.status, target),
  );
  const requested: EditorTarget | null =
    targetParam === "factura" ? "invoice" : targetParam === "remito" ? "delivery_note" : null;
  const target = requested ?? allowed[0] ?? null;
  if (target === null || !allowed.includes(target)) {
    return { ok: false, text: t("domainErrors.invalid_conversion"), backHref: back };
  }
  if (target === "delivery_note" && origin.isStockpile) {
    return { ok: false, text: t("domainErrors.stockpile_delivery_not_available"), backHref: back };
  }
  const customer = await getCounterCustomer(db, origin.customerId);
  if (customer === null) return { ok: false, text: t("domainErrors.customer_not_found"), backHref: back };
  const status = new Map((await getConversionStatus(db, origin.id)).map((item) => [item.itemId, item]));
  const articles = new Map(
    (await getCounterArticles(db, { articleIds: origin.items.map((item) => item.articleId), customerId: customer.id })).map(
      (article) => [article.id, article],
    ),
  );
  const lines: Omit<EditorLine, "key">[] = [];
  for (const item of origin.items) {
    const remaining = status.get(item.id)?.remaining[target] ?? "0.000";
    if (!toDecimal(remaining).greaterThan(0)) continue;
    lines.push({
      article: {
        id: item.articleId,
        code: item.articleCode,
        description: item.description,
        unitCode: item.unitCode,
        vatRate: item.vatRate,
        listPrice: item.unitPrice,
        stock: articles.get(item.articleId)?.stock ?? "0.000",
      },
      quantityText: formatQuantityText(toDecimal(remaining)),
      discountText: "",
      priceText: null,
      origin: {
        itemId: item.id,
        unitPrice: item.unitPrice,
        discountPct: item.discountPct,
        description: item.description,
        maxQuantity: remaining,
      },
    });
  }
  if (lines.length === 0) {
    return { ok: false, text: t("domainErrors.nothing_left_to_convert"), backHref: back };
  }
  return {
    ok: true,
    initial: {
      customer,
      mode: "origin",
      draftId: null,
      origin: {
        id: origin.id,
        type: origin.type,
        label: documentLabel(origin),
        href: back,
        target,
        skippedLines: origin.items.length - lines.length,
        isStockpile: origin.isStockpile,
      },
      lines,
      notes: "",
      focus: "lines",
    },
  };
}

async function loadNew(db: Db, customerId: number | null): Promise<Loaded> {
  const customer = customerId === null ? await getGenericCustomer(db) : await getCounterCustomer(db, customerId);
  if (customer === null) {
    return {
      ok: false,
      text: customerId === null ? t("counter.errors.noGenericCustomer") : t("domainErrors.customer_not_found"),
      backHref: "/mostrador",
    };
  }
  return {
    ok: true,
    initial: {
      customer,
      mode: "free",
      draftId: null,
      origin: null,
      lines: [],
      notes: "",
      focus: customerId === null ? "customer" : "article",
    },
  };
}

export default async function CounterNewDocumentPage({ searchParams }: PageProps<"/mostrador/nuevo">) {
  await requireArea("counter");
  const params = await searchParams;
  const db = getDb();
  const originId = parseRouteId(firstValue(params.desde));
  const draftId = parseRouteId(firstValue(params.borrador));
  const customerId = parseRouteId(firstValue(params.cliente));

  const loaded =
    originId !== null
      ? await loadOrigin(db, originId, firstValue(params.para))
      : draftId !== null
        ? await loadDraft(db, draftId)
        : await loadNew(db, customerId);
  if (!loaded.ok) return <Problem text={loaded.text} backHref={loaded.backHref} />;

  const query = new URLSearchParams();
  for (const name of ["desde", "para", "borrador", "cliente"]) {
    const value = firstValue(params[name]);
    if (value) query.set(name, value);
  }
  const key = query.toString();
  return <DocumentEditor key={key} initial={loaded.initial} hasQuery={key !== ""} />;
}
