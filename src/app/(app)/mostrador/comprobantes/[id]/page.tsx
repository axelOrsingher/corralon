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

/** A quantity of the status columns: "—" when zero or unknown, so what is left stands out. */
function QuantityCell({ value, strong = false }: { value: string | undefined; strong?: boolean }) {
  const zero = value === undefined || toDecimal(value).isZero();
  return (
    <td
      className={`px-3 py-2 text-right tabular-nums whitespace-nowrap ${zero ? "text-muted-foreground" : strong ? "font-semibold" : ""}`}
    >
      {zero ? "—" : formatQuantity(value)}
    </td>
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
        <div className="overflow-x-auto rounded-xl ring-1 ring-foreground/10">
          <table className="w-full min-w-[52rem] text-sm">
            <thead className="bg-muted/40 text-xs text-muted-foreground">
              <tr className="[&>th]:px-3 [&>th]:py-2 [&>th]:font-medium">
                <th className="text-left">{t("counter.lines.columns.code")}</th>
                <th className="text-left">{t("counter.lines.columns.description")}</th>
                <th className="text-right">{t("counter.lines.columns.quantity")}</th>
                <th className="text-right">
                  {showGross ? t("counter.lines.columns.priceGross") : t("counter.lines.columns.priceNet")}
                </th>
                <th className="text-right">{t("counter.lines.columns.discount")}</th>
                <th className="text-right">
                  {showGross ? t("counter.lines.columns.amountGross") : t("counter.lines.columns.amountNet")}
                </th>
                {showInvoiced ? <th className="text-right">{t("documents.conversion.invoiced")}</th> : null}
                {showDelivered ? <th className="text-right">{t("documents.conversion.delivered")}</th> : null}
                {stockpilePreview ? (
                  <>
                    <th className="text-right">{t("documents.conversion.stockpile.withdrawn")}</th>
                    <th className="text-right">{t("documents.conversion.stockpile.creditableNow")}</th>
                    <th className="text-right">{t("documents.conversion.stockpile.reserved")}</th>
                  </>
                ) : null}
                {showCredited ? <th className="text-right">{t("documents.conversion.credited")}</th> : null}
                {leftTargets.map((target) => (
                  <th key={target} className="text-right">
                    {t(`documents.conversion.left.${target}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {document.items.map((item, index) => {
                const line = status.get(item.id);
                const stockpileLine = stockpileLines.get(item.id);
                const returned = line ? toDecimal(line.returned) : null;
                return (
                  <tr key={item.id} className="border-t align-top">
                    <td className="px-3 py-2 font-mono text-xs whitespace-nowrap">{item.articleCode}</td>
                    <td className="max-w-96 px-3 py-2 break-words">{item.description}</td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">
                      {formatQuantityWithUnit(item.quantity, item.unitCode)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">
                      {formatMoney(showGross ? unitPriceWithVat(item.unitPrice, item.vatRate) : item.unitPrice)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">
                      {toDecimal(item.discountPct).isZero() ? "—" : formatPercentage(item.discountPct)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">
                      {formatMoney(grossAmounts ? grossAmounts[index]! : item.subtotal)}
                    </td>
                    {showInvoiced ? (
                      <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{line ? formatQuantity(line.invoiced) : "—"}</td>
                    ) : null}
                    {showDelivered ? (
                      <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">
                        {line ? formatQuantity(line.delivered) : "—"}
                        {returned?.greaterThan(0) ? (
                          <span className="block text-xs text-muted-foreground">
                            {t("documents.conversion.deliveredReturned", { quantity: formatQuantity(returned) })}
                          </span>
                        ) : null}
                      </td>
                    ) : null}
                    {stockpilePreview ? (
                      <>
                        <QuantityCell value={stockpileLine?.alreadyWithdrawn} />
                        <QuantityCell value={stockpileLine?.creditableNow} strong />
                        <QuantityCell value={stockpileLine?.reservedByPendingNotes} />
                      </>
                    ) : null}
                    {showCredited ? <QuantityCell value={line?.credited} /> : null}
                    {leftTargets.map((target) => (
                      <QuantityCell key={target} value={line?.remaining[target]} strong />
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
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
