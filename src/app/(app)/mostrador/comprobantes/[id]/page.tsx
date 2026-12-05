import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import {
  attemptKind,
  attemptKindText,
  isTechnicalAttempt,
  unavailableReasonText,
} from "@/components/documents/attempts";
import { type CreditableLine, DocumentActions } from "@/components/documents/document-actions";
import { DocumentStatusBadge, QuoteProgressBadge } from "@/components/documents/status-badge";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDocNumber } from "@/domain/customer";
import { formatDateTime, formatIsoDate } from "@/domain/dates";
import { isConversionAllowed } from "@/domain/document-conversion";
import { invoiceLetter } from "@/domain/invoice-letter";
import { quoteProgress } from "@/domain/quote-progress";
import { formatMoney, formatPercentage, formatQuantity, toDecimal } from "@/domain/money";
import { unitPriceWithVat } from "@/domain/totals";
import { vatIncludedLineTotals } from "@/domain/vat-included-lines";
import { t } from "@/i18n/es";
import { formatQuantityWithUnit } from "@/lib/units";
import { firstValue, parseRouteId } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getCompanySettings } from "@/server/services/company";
import {
  type AuthorizationAttempt,
  type DocumentDetail,
  type DocumentSummary,
  type ItemConversionStatus,
  documentLabel,
  getAuthorizationAttempts,
  getConversionStatus,
  getDocument,
  getStockpileCreditPreview,
  getVoidInfo,
} from "@/server/services/documents";

import { receiptPath } from "../../cuenta-corriente/paths";
import { DOCUMENTS_BASE_PATH, documentPath, editorPath } from "../paths";
import { shareLinksOf } from "../share";

function DataRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[11rem_1fr] gap-2 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

function ChainLink({ document }: { document: DocumentSummary }) {
  const href = document.type === "receipt" ? receiptPath(document.id) : documentPath(document.id);
  return (
    <li className="flex flex-wrap items-center gap-2 text-sm">
      <Link href={href} className="font-medium underline-offset-4 hover:underline">
        {documentLabel(document)}
      </Link>
      <span className="text-muted-foreground tabular-nums">{formatIsoDate(document.date)}</span>
      <DocumentStatusBadge status={document.status} />
      <span className="tabular-nums">{formatMoney(document.total)}</span>
    </li>
  );
}

function AttemptRow({ attempt }: { attempt: AuthorizationAttempt }) {
  const messages = [...attempt.errors, ...attempt.observations];
  const kindText = attemptKindText(attemptKind(attempt));
  return (
    <tr className="border-t align-top">
      <td className="px-3 py-2 tabular-nums whitespace-nowrap">{formatDateTime(attempt.createdAt)}</td>
      <td className="px-3 py-2 tabular-nums">{attempt.number ?? "—"}</td>
      <td className="px-3 py-2">
        {kindText ? <p>{kindText}</p> : <p>{t(`arca.attemptOutcomes.${attempt.outcome}`)}</p>}
        {attempt.verification ? (
          <p className="text-xs text-muted-foreground">{t(`arca.attemptVerifications.${attempt.verification}`)}</p>
        ) : null}
        {attempt.unavailableReason ? (
          <p className="text-xs text-muted-foreground">{unavailableReasonText(attempt.unavailableReason)}</p>
        ) : null}
      </td>
      <td className="px-3 py-2 text-xs">
        {messages.length === 0 ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {messages.map((message, index) => (
              <li key={index}>
                {message.code}: {message.message}
              </li>
            ))}
          </ul>
        )}
      </td>
      <td className="px-3 py-2 font-mono text-xs">{attempt.cae ?? ""}</td>
    </tr>
  );
}

/**
 * One status column of the lines (Facturado, Entregado, Retirado, Falta entregar, Se puede
 * acreditar...). The same list feeds the desktop table and the phone cards, so both always show
 * the same data.
 */
type StatusColumn = {
  key: string;
  label: string;
  /** Strong when not zero (what is left to do). */
  strong?: boolean;
  /** Shows zero as a number instead of "—" (Facturado / Entregado, as before T21). */
  plain?: boolean;
  valueOf: (itemId: number) => { value: string | undefined; note?: string | null };
};

/** A quantity of the status columns: "—" when zero or unknown, so what is left stands out. */
function StatusQuantity({ column, itemId }: { column: StatusColumn; itemId: number }) {
  const { value, note } = column.valueOf(itemId);
  if (column.plain) {
    return (
      <>
        {value === undefined ? "—" : formatQuantity(value)}
        {note ? <span className="block text-xs text-muted-foreground">{note}</span> : null}
      </>
    );
  }
  const zero = value === undefined || toDecimal(value).isZero();
  return (
    <span className={zero ? "text-muted-foreground" : column.strong ? "font-semibold" : undefined}>
      {zero ? "—" : formatQuantity(value)}
    </span>
  );
}

/** A labelled value of a line card (phones and narrow containers). */
function LineField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">{children}</dd>
    </div>
  );
}

function statusOf(items: ItemConversionStatus[]): Map<number, ItemConversionStatus> {
  return new Map(items.map((item) => [item.itemId, item]));
}

function anyLeft(items: ItemConversionStatus[], target: "invoice" | "delivery_note" | "credit_note"): boolean {
  return items.some((item) => toDecimal(item.remaining[target]).greaterThan(0));
}

type StockpilePreview = Awaited<ReturnType<typeof getStockpileCreditPreview>>;

/** Credit note lines of an authorized invoice: the stockpile rules when it is an acopio. */
function creditLinesOf(
  document: DocumentDetail,
  status: Map<number, ItemConversionStatus>,
  stockpilePreview: StockpilePreview | null,
): CreditableLine[] {
  if (document.type !== "invoice" || document.status !== "authorized") return [];
  if (document.isStockpile) {
    const preview = new Map((stockpilePreview ?? []).map((line) => [line.itemId, line]));
    return document.items.flatMap((item) => {
      const line = preview.get(item.id);
      if (!line || !toDecimal(line.creditable).greaterThan(0)) return [];
      return [
        {
          itemId: item.id,
          code: item.articleCode,
          description: item.description,
          unitCode: item.unitCode,
          creditable: line.creditableNow,
          delivered: "0.000",
          stockpile: {
            withdrawn: line.alreadyWithdrawn,
            reserved: line.reservedByPendingNotes,
            reasonKey: line.reasonKey,
          },
        },
      ];
    });
  }
  return document.items.flatMap((item) => {
    const line = status.get(item.id);
    if (!line || !toDecimal(line.remaining.credit_note).greaterThan(0)) return [];
    return [
      {
        itemId: item.id,
        code: item.articleCode,
        description: item.description,
        unitCode: item.unitCode,
        creditable: line.remaining.credit_note,
        // `delivered` is gross: what can still come back is delivered minus returned.
        delivered: toDecimal(line.delivered).minus(toDecimal(line.returned)).toFixed(3),
      },
    ];
  });
}

/**
 * Prices as the document shows them to the customer: B invoices and credit notes (and quotes or
 * delivery notes of a customer that gets B) WITH VAT, line amounts that add up to the total
 * (the PDF's allocation); A, net. `?precios=neto` shows net prices.
 */
function grossConventionOf(document: DocumentDetail, settings: Awaited<ReturnType<typeof getCompanySettings>>): boolean {
  if (document.type === "invoice" || document.type === "credit_note") return document.letter === "B";
  return (
    invoiceLetter(document.customer.vatCondition, {
      companyVatCondition: settings.vatCondition,
      monotaxInvoiceLetter: settings.monotaxInvoiceLetter,
    }) === "B"
  );
}

export default async function CounterDocumentPage({
  params,
  searchParams,
}: PageProps<"/mostrador/comprobantes/[id]">) {
  await requireArea("counter");
  const id = parseRouteId((await params).id);
  const showNetParam = firstValue((await searchParams).precios) === "neto";
  const db = getDb();
  const document = id === null ? null : await getDocument(db, id);
  if (document === null) notFound();
  if (document.type === "receipt") redirect(receiptPath(document.id));

  const fiscal = document.type === "invoice" || document.type === "credit_note";
  const [conversion, attempts, settings] = await Promise.all([
    getConversionStatus(db, document.id),
    fiscal ? getAuthorizationAttempts(db, document.id) : Promise.resolve([]),
    getCompanySettings(db),
  ]);
  const grossDocument = grossConventionOf(document, settings);
  const showGross = grossDocument && !showNetParam;
  const grossAmounts = showGross ? vatIncludedLineTotals(document.items) : null;
  const status = statusOf(conversion);
  const links = shareLinksOf(document, settings.legalName);
  const label = documentLabel(document);

  const canTo = (target: "invoice" | "delivery_note") =>
    isConversionAllowed(document.type, document.status, target) && anyLeft(conversion, target);
  const invoiceHref = canTo("invoice") ? editorPath({ originId: document.id, target: "factura" }) : null;
  const deliveryHref =
    canTo("delivery_note") && !document.isStockpile ? editorPath({ originId: document.id, target: "remito" }) : null;
  const editHref =
    document.type === "quote" && document.status === "draft" && document.originId === null
      ? editorPath({ draftId: document.id })
      : null;
  // A stockpile invoice is withdrawn from the customer's pool, not through its chain: its
  // per-line status comes from the same preview as its credit note dialog (T21, bug 4).
  const stockpilePreview =
    document.type === "invoice" && document.isStockpile && document.status === "authorized"
      ? await getStockpileCreditPreview(db, document.id)
      : null;
  const stockpileLines = new Map((stockpilePreview ?? []).map((line) => [line.itemId, line]));
  const creditLines = creditLinesOf(document, status, stockpilePreview);
  const voidInfo = document.status === "voided" ? await getVoidInfo(db, document.id) : null;
  const progress = quoteProgress(document.type, document.status, conversion);

  const technical = attempts.filter(isTechnicalAttempt);
  const visibleAttempts = attempts.filter((attempt) => !isTechnicalAttempt(attempt));
  const showInvoiced = document.type !== "invoice" && document.type !== "credit_note";
  const showDelivered =
    document.type !== "delivery_note" && document.type !== "credit_note" && stockpilePreview === null;
  const showCredited = document.type === "invoice";
  // One "what is left" column per action this document allows now (stockpile: its own columns).
  const leftTargets = (["invoice", "delivery_note", "credit_note"] as const).filter(
    (target) =>
      isConversionAllowed(document.type, document.status, target) &&
      !(document.isStockpile && target !== "invoice"),
  );

  const statusColumns: StatusColumn[] = [
    ...(showInvoiced
      ? [
          {
            key: "invoiced",
            label: t("documents.conversion.invoiced"),
            plain: true,
            valueOf: (itemId: number) => ({ value: status.get(itemId)?.invoiced }),
          },
        ]
      : []),
    ...(showDelivered
      ? [
          {
            key: "delivered",
            label: t("documents.conversion.delivered"),
            plain: true,
            valueOf: (itemId: number) => {
              const line = status.get(itemId);
              const returned = line ? toDecimal(line.returned) : null;
              return {
                value: line?.delivered,
                note: returned?.greaterThan(0)
                  ? t("documents.conversion.deliveredReturned", { quantity: formatQuantity(returned) })
                  : null,
              };
            },
          },
        ]
      : []),
    ...(stockpilePreview
      ? [
          {
            key: "withdrawn",
            label: t("documents.conversion.stockpile.withdrawn"),
            valueOf: (itemId: number) => ({ value: stockpileLines.get(itemId)?.alreadyWithdrawn }),
          },
          {
            key: "creditableNow",
            label: t("documents.conversion.stockpile.creditableNow"),
            strong: true,
            valueOf: (itemId: number) => ({ value: stockpileLines.get(itemId)?.creditableNow }),
          },
          {
            key: "reserved",
            label: t("documents.conversion.stockpile.reserved"),
            valueOf: (itemId: number) => ({ value: stockpileLines.get(itemId)?.reservedByPendingNotes }),
          },
        ]
      : []),
    ...(showCredited
      ? [
          {
            key: "credited",
            label: t("documents.conversion.credited"),
            valueOf: (itemId: number) => ({ value: status.get(itemId)?.credited }),
          },
        ]
      : []),
    ...leftTargets.map((target) => ({
      key: `left-${target}`,
      label: t(`documents.conversion.left.${target}`),
      strong: true,
      valueOf: (itemId: number) => ({ value: status.get(itemId)?.remaining[target] }),
    })),
  ];
  const priceLabel = showGross ? t("counter.lines.columns.priceGross") : t("counter.lines.columns.priceNet");
  const amountLabel = showGross ? t("counter.lines.columns.amountGross") : t("counter.lines.columns.amountNet");
  const lineViews = document.items.map((item, index) => ({
    id: item.id,
    code: item.articleCode,
    description: item.description,
    quantity: formatQuantityWithUnit(item.quantity, item.unitCode),
    price: formatMoney(showGross ? unitPriceWithVat(item.unitPrice, item.vatRate) : item.unitPrice),
    discount: toDecimal(item.discountPct).isZero() ? "—" : formatPercentage(item.discountPct),
    amount: formatMoney(grossAmounts ? grossAmounts[index]! : item.subtotal),
  }));

  return (
    <main className="flex w-full max-w-6xl flex-1 flex-col gap-5 p-4 md:p-8">
      <Link href={DOCUMENTS_BASE_PATH} className="text-sm text-muted-foreground underline-offset-4 hover:underline">
        ← {t("documents.back")}
      </Link>

      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">{label}</h1>
          <DocumentStatusBadge status={document.status} />
          {progress ? <QuoteProgressBadge progress={progress} /> : null}
          {document.isStockpile ? <Badge variant="secondary">{t("documents.stockpile")}</Badge> : null}
          {document.returnsGoods ? <Badge variant="secondary">{t("documents.returnsGoods")}</Badge> : null}
        </div>
        {voidInfo ? (
          <section
            aria-label={t("documents.voidInfo.title")}
            className="rounded-lg border border-foreground/15 bg-muted/50 p-3 text-sm"
          >
            <p className="font-medium">
              {voidInfo.userName
                ? t("documents.voidInfo.when", { date: formatDateTime(voidInfo.at), user: voidInfo.userName })
                : t("documents.voidInfo.whenSystem", { date: formatDateTime(voidInfo.at) })}
            </p>
            <p className="break-words">
              {voidInfo.reason === "arca_rejected"
                ? t("documents.voidInfo.arcaRejected")
                : voidInfo.reason
                  ? t("documents.voidInfo.reason", { reason: voidInfo.reason })
                  : t("documents.voidInfo.noReason")}
            </p>
          </section>
        ) : null}
        {document.status === "pending_cae" ? (
          <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
            {t("counter.result.fiscal.pending.body")}
          </p>
        ) : null}
        <DocumentActions
          id={document.id}
          type={document.type}
          status={document.status}
          isStockpile={document.isStockpile}
          links={links}
          editHref={editHref}
          invoiceHref={invoiceHref}
          deliveryHref={deliveryHref}
          creditLines={creditLines}
        />
      </header>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t("documents.detail.customer")}</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="divide-y">
              <DataRow label={t("documents.detail.name")}>
                <Link href={`/mostrador/clientes/${document.customer.id}`} className="font-medium underline-offset-4 hover:underline">
                  {document.customer.legalName}
                </Link>
              </DataRow>
              <DataRow label={t("documents.detail.vatCondition")}>
                {t(`customers.vatConditions.${document.customer.vatCondition}`)}
              </DataRow>
              <DataRow label={t("documents.detail.document")}>
                {document.customer.docNumber
                  ? formatDocNumber(document.customer.docType, document.customer.docNumber)
                  : t("customers.noDocument")}
              </DataRow>
              {document.customer.phone ? (
                <DataRow label={t("customers.form.phone")}>{document.customer.phone}</DataRow>
              ) : null}
            </dl>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("documents.detail.data")}</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="divide-y">
              <DataRow label={t("documents.detail.date")}>{formatIsoDate(document.date)}</DataRow>
              <DataRow label={t("documents.detail.user")}>
                {document.userName} · {formatDateTime(document.createdAt)}
              </DataRow>
              {document.paymentTerm ? (
                <DataRow label={t("counter.invoice.paymentTerm")}>{t(`arca.paymentTerms.${document.paymentTerm}`)}</DataRow>
              ) : null}
              {document.cae ? (
                <DataRow label={t("counter.result.cae")}>
                  <span className="font-mono">{document.cae}</span>
                  {document.caeDueDate ? (
                    <span className="text-muted-foreground"> · {t("documents.detail.caeDue", { date: formatIsoDate(document.caeDueDate) })}</span>
                  ) : null}
                </DataRow>
              ) : null}
            </dl>
          </CardContent>
        </Card>
      </div>

      <section className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold">{t("documents.detail.items")}</h2>
          {grossDocument ? (
            <p className="text-sm text-muted-foreground">
              {showGross ? t("documents.detail.pricesGross") : t("documents.detail.pricesNet")}{" "}
              <Link
                href={showGross ? `${documentPath(document.id)}?precios=neto` : documentPath(document.id)}
                className="font-medium text-foreground underline underline-offset-4"
                replace
                scroll={false}
              >
                {showGross ? t("documents.detail.showNet") : t("documents.detail.showGross")}
              </Link>
            </p>
          ) : null}
        </div>
        {/* Wide container: the table. Narrow (phones, or a squeezed main column): one card per
            line with the same fields, labelled (T21, container queries so the sidebar counts). */}
        <div className="@container">
          <div className="hidden overflow-x-auto rounded-xl ring-1 ring-foreground/10 @3xl:block">
            <table className="w-full min-w-[52rem] text-sm">
              <thead className="bg-muted/40 text-xs text-muted-foreground">
                <tr className="[&>th]:px-3 [&>th]:py-2 [&>th]:font-medium">
                  <th className="text-left">{t("counter.lines.columns.code")}</th>
                  <th className="text-left">{t("counter.lines.columns.description")}</th>
                  <th className="text-right">{t("counter.lines.columns.quantity")}</th>
                  <th className="text-right">{priceLabel}</th>
                  <th className="text-right">{t("counter.lines.columns.discount")}</th>
                  <th className="text-right">{amountLabel}</th>
                  {statusColumns.map((column) => (
                    <th key={column.key} className="text-right">
                      {column.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {lineViews.map((line) => (
                  <tr key={line.id} className="border-t align-top">
                    <td className="px-3 py-2 font-mono text-xs whitespace-nowrap">{line.code}</td>
                    <td className="max-w-96 px-3 py-2 break-words">{line.description}</td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{line.quantity}</td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{line.price}</td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{line.discount}</td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{line.amount}</td>
                    {statusColumns.map((column) => (
                      <td key={column.key} className="px-3 py-2 text-right tabular-nums whitespace-nowrap">
                        <StatusQuantity column={column} itemId={line.id} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ul className="flex flex-col gap-3 @3xl:hidden">
            {lineViews.map((line) => (
              <li key={line.id} className="flex flex-col gap-3 rounded-xl p-4 ring-1 ring-foreground/10">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium break-words">{line.description}</p>
                    <p className="font-mono text-xs text-muted-foreground">{line.code}</p>
                  </div>
                  <span className="text-right font-medium tabular-nums whitespace-nowrap">{line.amount}</span>
                </div>
                <dl className="grid grid-cols-3 gap-x-3 gap-y-2 border-t pt-3 text-sm">
                  <LineField label={t("counter.lines.columns.quantity")}>{line.quantity}</LineField>
                  <LineField label={priceLabel}>{line.price}</LineField>
                  <LineField label={t("counter.lines.columns.discount")}>{line.discount}</LineField>
                </dl>
                {statusColumns.length > 0 ? (
                  <dl className="grid grid-cols-3 gap-x-3 gap-y-2 border-t pt-3 text-sm">
                    {statusColumns.map((column) => (
                      <LineField key={column.key} label={column.label}>
                        <StatusQuantity column={column} itemId={line.id} />
                      </LineField>
                    ))}
                  </dl>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
        <dl className="ml-auto flex w-full max-w-xs flex-col gap-1 text-sm">
          <div className="flex justify-between">
            <dt className="text-muted-foreground">{t("counter.totals.net")}</dt>
            <dd className="tabular-nums">{formatMoney(document.netAmount)}</dd>
          </div>
          {document.vatBreakdown.map((line) => (
            <div key={line.vatRate} className="flex justify-between">
              <dt className="text-muted-foreground">{t("counter.totals.vat", { rate: formatPercentage(line.vatRate) })}</dt>
              <dd className="tabular-nums">{formatMoney(line.vatAmount)}</dd>
            </div>
          ))}
          <div className="flex justify-between border-t pt-1 text-base font-semibold">
            <dt>{t("counter.totals.total")}</dt>
            <dd className="tabular-nums">{formatMoney(document.total)}</dd>
          </div>
        </dl>
      </section>

      {document.notes ? (
        <section className="flex flex-col gap-1">
          <h2 className="text-lg font-semibold">{t("counter.notes")}</h2>
          <p className="text-sm whitespace-pre-wrap break-words">{document.notes}</p>
        </section>
      ) : null}

      <section className="grid gap-4 md:grid-cols-2">
        <div className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold">{t("documents.detail.origin")}</h2>
          {document.origin ? (
            <ul>
              <ChainLink document={document.origin} />
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">{t("documents.detail.noOrigin")}</p>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold">{t("documents.detail.derived")}</h2>
          {document.derived.length > 0 ? (
            <ul className="flex flex-col gap-1">
              {document.derived.map((derived) => (
                <ChainLink key={derived.id} document={derived} />
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">{t("documents.detail.noDerived")}</p>
          )}
        </div>
      </section>

      {fiscal ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold">{t("documents.attempts.title")}</h2>
          {attempts.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("documents.attempts.empty")}</p>
          ) : (
            <>
              <AttemptsTable attempts={visibleAttempts} />
              {technical.length > 0 ? (
                <details className="text-sm">
                  <summary className="cursor-pointer text-muted-foreground underline-offset-4 hover:underline">
                    {t("documents.attempts.showTechnical", { count: technical.length })}
                  </summary>
                  <div className="mt-2 flex flex-col gap-2">
                    <AttemptsTable attempts={technical} />
                  </div>
                </details>
              ) : null}
            </>
          )}
        </section>
      ) : null}
    </main>
  );
}

function AttemptsTable({ attempts }: { attempts: AuthorizationAttempt[] }) {
  if (attempts.length === 0) return null;
  return (
    <div className="overflow-x-auto rounded-xl ring-1 ring-foreground/10">
      <table className="w-full min-w-[44rem] text-sm">
        <thead className="bg-muted/40 text-xs text-muted-foreground">
          <tr className="[&>th]:px-3 [&>th]:py-2 [&>th]:text-left [&>th]:font-medium">
            <th>{t("documents.attempts.date")}</th>
            <th>{t("documents.attempts.number")}</th>
            <th>{t("documents.attempts.result")}</th>
            <th>{t("documents.attempts.messages")}</th>
            <th>{t("counter.result.cae")}</th>
          </tr>
        </thead>
        <tbody>
          {attempts.map((attempt) => (
            <AttemptRow key={attempt.id} attempt={attempt} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
