import { Document, Page, Text, View, renderToBuffer } from "@react-pdf/renderer";

import { formatDocNumber } from "@/domain/customer";
import { formatIsoDate } from "@/domain/dates";
import { formatDocumentNumber } from "@/domain/document-conversion";
import { formatMoney, toDecimal } from "@/domain/money";
import type { AccountPosition } from "@/domain/payments";
import type { PaymentMethod } from "@/domain/types";
import { t } from "@/i18n/es";
import type { CompanySettings } from "@/server/services/company";
import type { AccountStatement, OpenInvoice, ReceiptDetail } from "@/server/services/accounts";

import { registerPdfFonts } from "./fonts";
import { Field, PAGE_PADDING, cuitText, grossIncomeText, sanitizePrintable, styles } from "./render";
import type { PrintableCompany, PrintableCustomer } from "./types";

// PDFs of the current account (T16): the receipt and the account statement ("resumen de
// cuenta"). Same A4 look and primitives as the document PDFs of T15 (render.tsx); a receipt is
// not an item-based document, so it has its own layout instead of a `PrintableDocument`.

export interface PrintableReceipt {
  company: PrintableCompany;
  customer: PrintableCustomer;
  /** `0003-00000012`. */
  number: string;
  date: string;
  total: string;
  payments: { method: PaymentMethod; amount: string; reference: string | null }[];
  applications: { label: string; date: string; amount: string }[];
  unapplied: string;
  notes: string | null;
  voided: boolean;
  voidReason: string | null;
}

export interface PrintableStatement {
  company: PrintableCompany;
  customer: PrintableCustomer;
  /** Day it is printed. */
  issuedOn: string;
  dateFrom: string | null;
  dateTo: string | null;
  openingBalance: string;
  entries: {
    date: string;
    /** Kind text plus document ("Factura B 0003-…", "Anulación de recibo Recibo 0003-…"). */
    description: string;
    voided: boolean;
    debit: string;
    credit: string;
    balance: string;
  }[];
  totalDebit: string;
  totalCredit: string;
  closingBalance: string;
  /** The period had more lines than the PDF prints: only the most recent ones are in `entries`. */
  truncated: boolean;
  openInvoices: { label: string; date: string; ageDays: number; total: string; open: string }[];
  /** How the CURRENT balance splits (`accountPosition`): printed under the open invoices. */
  position: Pick<AccountPosition, "openTotal" | "customerCredit" | "undocumentedDebt">;
}

type CompanyInput = Pick<
  CompanySettings,
  "legalName" | "taxId" | "vatCondition" | "address" | "grossIncomeNumber" | "activityStartDate"
>;

function companyBlock(company: CompanyInput): PrintableCompany {
  return {
    legalName: company.legalName,
    taxId: company.taxId,
    vatCondition: company.vatCondition,
    address: company.address ?? null,
    grossIncomeNumber: company.grossIncomeNumber ?? null,
    activityStartDate: company.activityStartDate ?? null,
  };
}

/** Receipt detail (`getReceipt`) -> what the receipt PDF prints. */
export function toPrintableReceipt(receipt: ReceiptDetail, company: CompanyInput): PrintableReceipt {
  return {
    company: companyBlock(company),
    customer: {
      name: receipt.customer.legalName,
      docType: receipt.customer.docType,
      docNumber: receipt.customer.docNumber,
      vatCondition: receipt.customer.vatCondition,
      address: receipt.customer.address,
    },
    number: formatDocumentNumber(receipt.pointOfSale, receipt.number ?? 0),
    date: receipt.date,
    total: receipt.total,
    payments: receipt.payments.map(({ method, amount, reference }) => ({ method, amount, reference })),
    applications: receipt.applications.map((application) => ({
      label: application.label,
      date: application.documentDate,
      amount: application.amount,
    })),
    unapplied: receipt.status === "voided" ? "0.00" : receipt.unapplied,
    notes: receipt.notes,
    voided: receipt.status === "voided",
    voidReason: receipt.voidReason,
  };
}

/** Statement (`getAccountStatement`) and open invoices -> what the statement PDF prints. */
export function toPrintableStatement(
  statement: AccountStatement,
  openInvoices: readonly OpenInvoice[],
  position: Pick<AccountPosition, "openTotal" | "customerCredit" | "undocumentedDebt">,
  customer: PrintableCustomer,
  company: CompanyInput,
  issuedOn: string,
): PrintableStatement {
  return {
    company: companyBlock(company),
    customer,
    issuedOn,
    dateFrom: statement.dateFrom,
    dateTo: statement.dateTo,
    openingBalance: statement.openingBalance,
    entries: statement.entries.map((entry) => ({
      date: entry.date,
      description:
        entry.kind === "receipt_void"
          ? `${t("account.statement.kinds.receipt_void")} · ${entry.label ?? ""}`
          : (entry.label ?? t("account.statement.kinds.other")),
      voided: entry.documentStatus === "voided" && entry.kind !== "receipt_void",
      debit: entry.debit,
      credit: entry.credit,
      balance: entry.balance,
    })),
    totalDebit: statement.totalDebit,
    totalCredit: statement.totalCredit,
    closingBalance: statement.closingBalance,
    truncated: statement.truncated,
    openInvoices: openInvoices.map((invoice) => ({
      label: invoice.label,
      date: invoice.date,
      ageDays: invoice.ageDays,
      total: invoice.total,
      open: invoice.open,
    })),
    position: {
      openTotal: position.openTotal,
      customerCredit: position.customerCredit,
      undocumentedDebt: position.undocumentedDebt,
    },
  };
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

function Header({
  company,
  title,
  number,
  date,
}: {
  company: PrintableCompany;
  title: string;
  number: string | null;
  date: string;
}) {
  return (
    <View fixed>
      <View style={styles.header}>
        <View style={[styles.headerHalf, styles.headerLeft]}>
          <Text style={styles.companyName}>{company.legalName}</Text>
          {company.address ? <Field label={t("pdf.company.address")} value={company.address} /> : null}
          <Field
            label={t("pdf.company.vatCondition")}
            value={t(`customers.vatConditions.${company.vatCondition}`)}
          />
        </View>
        <View style={[styles.headerHalf, styles.headerRight]}>
          <Text style={styles.docTitle}>{title}</Text>
          {number === null ? null : (
            <Text style={styles.docNumber}>{t("pdf.number", { number })}</Text>
          )}
          <Text style={styles.notValid}>{t("pdf.notValidAsInvoice")}</Text>
          <Field label={t("pdf.issueDate")} value={formatIsoDate(date)} />
          <Field label={t("pdf.company.cuit")} value={cuitText(company.taxId)} />
          {company.grossIncomeNumber ? (
            <Field
              label={t("pdf.company.grossIncome")}
              value={grossIncomeText(company.grossIncomeNumber)}
            />
          ) : null}
        </View>
        <View style={styles.letterBox}>
          <Text style={styles.letter}>X</Text>
        </View>
      </View>
    </View>
  );
}

function CustomerBlock({ customer }: { customer: PrintableCustomer }) {
  const doc =
    customer.docType === null || customer.docNumber === null
      ? t("pdf.customer.noDocument")
      : formatDocNumber(customer.docType, customer.docNumber);
  return (
    <View style={styles.box}>
      <View style={styles.customerGrid}>
        <View style={styles.customerColumn}>
          <Field label={t("pdf.customer.name")} value={customer.name} />
          <Field label={t("pdf.customer.address")} value={customer.address ?? "—"} />
        </View>
        <View style={styles.customerColumn}>
          <Field
            label={
              customer.docType === null
                ? t("pdf.customer.document")
                : t(`customers.docShort.${customer.docType}`)
            }
            value={doc}
          />
          <Field
            label={t("pdf.customer.vatCondition")}
            value={t(`customers.vatConditions.${customer.vatCondition}`)}
          />
        </View>
      </View>
    </View>
  );
}

interface Column<Row> {
  key: string;
  label: string;
  width?: number;
  align?: "right";
  value: (row: Row) => string;
}

function cellStyle(column: { width?: number; align?: "right" }) {
  return [
    styles.cell,
    column.width === undefined ? { flexGrow: 1, flexBasis: 0 } : { width: column.width },
    column.align === "right" ? styles.right : {},
  ];
}

function Table<Row>({
  title,
  columns,
  rows,
  muted,
}: {
  title?: string;
  columns: Column<Row>[];
  rows: readonly Row[];
  muted?: (row: Row) => boolean;
}) {
  return (
    <View style={styles.table}>
      {title ? <Text style={[styles.sectionTitle, { marginTop: 4, marginBottom: 4 }]}>{title}</Text> : null}
      <View style={styles.tableHeader} fixed>
        {columns.map((column) => (
          <Text key={column.key} style={cellStyle(column)}>
            {column.label}
          </Text>
        ))}
      </View>
      {rows.map((row, index) => (
        <View key={index} style={[styles.row, muted?.(row) ? styles.muted : {}]} wrap={false}>
          {columns.map((column) => (
            <Text key={column.key} style={cellStyle(column)}>
              {column.value(row)}
            </Text>
          ))}
        </View>
      ))}
    </View>
  );
}

function TotalsLine({ label, value, grand = false }: { label: string; value: string; grand?: boolean }) {
  return (
    <View style={grand ? styles.grandTotal : styles.totalsLine}>
      <Text style={grand ? {} : styles.muted}>{label}</Text>
      <Text>{value}</Text>
    </View>
  );
}

function Watermark({ text }: { text: string | null }) {
  if (text === null) return null;
  return (
    <View style={styles.watermarkArea} fixed>
      <Text style={styles.watermark}>{text}</Text>
    </View>
  );
}

function PageFooter({ text }: { text: string }) {
  return (
    <>
      <View style={styles.footerLine} fixed />
      <Text style={[styles.footerText, { left: PAGE_PADDING, width: 380 }]} fixed>
        {text}
      </Text>
      <Text
        style={[styles.footerText, { right: PAGE_PADDING, width: 120, textAlign: "right" }]}
        fixed
        render={({ pageNumber, totalPages }) => t("pdf.page", { page: pageNumber, pages: totalPages })}
      />
    </>
  );
}

function amount(value: string): string {
  return formatMoney(value);
}

/** "Saldo deudor $ 1.234,00" / "Saldo a favor $ 50,00". */
function balanceText(value: string): string {
  const decimal = toDecimal(value);
  return decimal.isNegative() ? formatMoney(decimal.negated()) : formatMoney(decimal);
}

// ---------------------------------------------------------------------------
// Receipt
// ---------------------------------------------------------------------------

function ReceiptPdf({ data }: { data: PrintableReceipt }) {
  const title = `${t("account.pdf.receiptTitle")} ${data.number}`;
  return (
    <Document title={title} author={data.company.legalName} creator={t("app.name")} language="es-AR">
      <Page size="A4" style={styles.page}>
        <Watermark text={data.voided ? t("account.pdf.voidedWatermark") : null} />
        <Header company={data.company} title={t("account.pdf.receiptTitle")} number={data.number} date={data.date} />
        <CustomerBlock customer={data.customer} />
        {data.voided ? (
          <Text style={[styles.docTitle, { color: "#b91c1c", textAlign: "center", marginBottom: 6 }]}>
            {t("account.pdf.voidedMark")}
          </Text>
        ) : null}
        <View style={styles.referenceBox}>
          <Text>
            <Text style={styles.muted}>{t("account.pdf.receivedFrom")} </Text>
            <Text style={styles.bold}>{data.customer.name}</Text>
            <Text style={styles.muted}> {t("account.pdf.theSumOf")} </Text>
            <Text style={styles.bold}>{amount(data.total)}</Text>
          </Text>
        </View>
        <Table
          title={t("account.pdf.paymentsTitle")}
          rows={data.payments}
          columns={[
            { key: "method", label: t("account.pdf.columns.method"), width: 110, value: (row) => t(`account.methods.${row.method}`) },
            { key: "reference", label: t("account.pdf.columns.reference"), value: (row) => row.reference ?? "" },
            { key: "amount", label: t("account.pdf.columns.amount"), width: 100, align: "right", value: (row) => amount(row.amount) },
          ]}
        />
        {data.applications.length > 0 ? (
          <Table
            title={t("account.pdf.applicationsTitle")}
            rows={data.applications}
            columns={[
              { key: "document", label: t("account.pdf.columns.document"), value: (row) => row.label },
              { key: "date", label: t("account.pdf.columns.date"), width: 80, value: (row) => formatIsoDate(row.date) },
              { key: "amount", label: t("account.pdf.columns.applied"), width: 100, align: "right", value: (row) => amount(row.amount) },
            ]}
          />
        ) : null}
        <View style={styles.totalsArea} wrap={false}>
          <View style={styles.totalsLeft} />
          <View style={styles.totalsBox}>
            {toDecimal(data.unapplied).isZero() && !data.voided ? null : (
              <TotalsLine
                label={t("account.pdf.unapplied")}
                value={amount(data.voided ? "0" : data.unapplied)}
              />
            )}
            <TotalsLine label={t("account.pdf.total")} value={amount(data.total)} grand />
          </View>
        </View>
        {data.notes ? (
          <View style={styles.notes} wrap={false}>
            <Text style={styles.sectionTitle}>{t("pdf.notes")}</Text>
            <Text>{data.notes}</Text>
          </View>
        ) : null}
        {data.voided ? (
          <Text style={styles.demoLegend}>
            {t("account.pdf.voidedLegend", { reason: data.voidReason ?? "—" })}
          </Text>
        ) : (
          <View style={styles.signatures} wrap={false}>
            <View style={{ width: "30%" }} />
            <View style={{ width: "30%" }} />
            <Text style={styles.signature}>{t("account.pdf.signature")}</Text>
          </View>
        )}
        <PageFooter text={`${title} · ${data.company.legalName}`} />
      </Page>
    </Document>
  );
}

// ---------------------------------------------------------------------------
// Statement
// ---------------------------------------------------------------------------

function periodText(data: PrintableStatement): string {
  if (data.dateFrom !== null && data.dateTo !== null) {
    return t("account.pdf.period", { from: formatIsoDate(data.dateFrom), to: formatIsoDate(data.dateTo) });
  }
  if (data.dateFrom !== null) return t("account.pdf.periodFrom", { from: formatIsoDate(data.dateFrom) });
  if (data.dateTo !== null) return t("account.pdf.periodTo", { to: formatIsoDate(data.dateTo) });
  return t("account.pdf.periodAll");
}

function StatementPdf({ data }: { data: PrintableStatement }) {
  const title = t("account.pdf.statementTitle");
  const closing = toDecimal(data.closingBalance);
  const hasOpening = data.dateFrom !== null || data.truncated;
  const credit = toDecimal(data.position.customerCredit);
  const debt = toDecimal(data.position.undocumentedDebt);
  return (
    <Document title={`${title} · ${data.customer.name}`} author={data.company.legalName} creator={t("app.name")} language="es-AR">
      <Page size="A4" style={styles.page}>
        <Header company={data.company} title={title} number={null} date={data.issuedOn} />
        <CustomerBlock customer={data.customer} />
        <View style={styles.referenceBox}>
          <Text style={styles.bold}>{periodText(data)}</Text>
          {data.truncated ? (
            <Text style={styles.muted}>{t("account.pdf.truncated", { count: data.entries.length })}</Text>
          ) : null}
        </View>
        <Table
          rows={[
            ...(hasOpening
              ? [{ date: data.dateFrom ?? data.entries[0]?.date ?? data.issuedOn, description: t("account.pdf.opening"), voided: false, debit: "0", credit: "0", balance: data.openingBalance }]
              : []),
            ...data.entries,
          ]}
          muted={(row) => row.voided}
          columns={[
            { key: "date", label: t("account.pdf.columns.date"), width: 62, value: (row) => formatIsoDate(row.date) },
            {
              key: "document",
              label: t("account.pdf.columns.document"),
              value: (row) => (row.voided ? `${row.description} (${t("account.statement.voided")})` : row.description),
            },
            { key: "debit", label: t("account.pdf.columns.debit"), width: 80, align: "right", value: (row) => (toDecimal(row.debit).isZero() ? "" : amount(row.debit)) },
            { key: "credit", label: t("account.pdf.columns.credit"), width: 80, align: "right", value: (row) => (toDecimal(row.credit).isZero() ? "" : amount(row.credit)) },
            { key: "balance", label: t("account.pdf.columns.balance"), width: 86, align: "right", value: (row) => amount(row.balance) },
          ]}
        />
        {data.entries.length === 0 ? (
          <Text style={[styles.muted, { marginTop: 6 }]}>{t("account.pdf.noMovements")}</Text>
        ) : null}
        <View style={styles.totalsArea} wrap={false}>
          <View style={styles.totalsLeft} />
          <View style={styles.totalsBox}>
            {hasOpening ? (
              <TotalsLine label={t("account.pdf.opening")} value={amount(data.openingBalance)} />
            ) : null}
            <TotalsLine label={t("account.pdf.columns.debit")} value={amount(data.totalDebit)} />
            <TotalsLine label={t("account.pdf.columns.credit")} value={amount(data.totalCredit)} />
            <TotalsLine
              label={closing.isNegative() ? t("account.pdf.inFavor") : t("account.pdf.owes")}
              value={balanceText(data.closingBalance)}
              grand
            />
          </View>
        </View>
        {data.openInvoices.length > 0 ? (
          <Table
            title={t("account.pdf.openInvoicesTitle")}
            rows={data.openInvoices}
            columns={[
              { key: "document", label: t("account.pdf.columns.document"), value: (row) => row.label },
              { key: "date", label: t("account.pdf.columns.date"), width: 62, value: (row) => formatIsoDate(row.date) },
              { key: "age", label: t("account.pdf.columns.age"), width: 70, align: "right", value: (row) => ageText(row.ageDays) },
              { key: "total", label: t("account.pdf.total"), width: 80, align: "right", value: (row) => amount(row.total) },
              { key: "open", label: t("account.pdf.columns.open"), width: 86, align: "right", value: (row) => amount(row.open) },
            ]}
          />
        ) : null}
        {data.openInvoices.length > 0 || !credit.isZero() || !debt.isZero() ? (
          <View style={styles.totalsArea} wrap={false}>
            <View style={styles.totalsLeft} />
            <View style={styles.totalsBox}>
              <TotalsLine label={t("account.pdf.openTotal")} value={amount(data.position.openTotal)} />
              {credit.isZero() ? null : (
                <TotalsLine label={t("account.pdf.customerCredit")} value={amount(credit.negated().toFixed(2))} />
              )}
              {debt.isZero() ? null : (
                <TotalsLine label={t("account.pdf.undocumentedDebt")} value={amount(data.position.undocumentedDebt)} />
              )}
            </View>
          </View>
        ) : null}
        <PageFooter
          text={`${title} · ${data.customer.name} · ${t("account.pdf.issuedOn", { date: formatIsoDate(data.issuedOn) })}`}
        />
      </Page>
    </Document>
  );
}

/** "de hoy", "1 día", "12 días". */
export function ageText(days: number): string {
  if (days <= 0) return t("account.age.today");
  if (days === 1) return t("account.age.one");
  return t("account.age.days", { days });
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

async function toBytes(element: Parameters<typeof renderToBuffer>[0]): Promise<Uint8Array> {
  const buffer = await renderToBuffer(element);
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

/** A4 PDF of a receipt (a voided one carries an "ANULADO" watermark and the reason). */
export async function renderReceiptPdf(data: PrintableReceipt): Promise<Uint8Array> {
  registerPdfFonts();
  return toBytes(<ReceiptPdf data={sanitizePrintable(data)} />);
}

/** A4 PDF of a customer's account statement with running balance and open invoices. */
export async function renderStatementPdf(data: PrintableStatement): Promise<Uint8Array> {
  registerPdfFonts();
  return toBytes(<StatementPdf data={sanitizePrintable(data)} />);
}

/** `Recibo-0003-00000012.pdf`. */
export function receiptPdfFileName(number: string): string {
  return `${t("account.pdf.fileNames.receipt")}-${number}.pdf`;
}

/** `Resumen-de-cuenta-123-2026-11-29.pdf` (customer id, day printed). */
export function statementPdfFileName(customerId: number, issuedOn: string): string {
  return `${t("account.pdf.fileNames.statement")}-${customerId}-${issuedOn}.pdf`;
}
