import {
  Document,
  Image,
  Page,
  StyleSheet,
  Text,
  View,
  renderToBuffer,
} from "@react-pdf/renderer";
import QRCode from "qrcode";
import type { ReactNode } from "react";

import { formatIsoDate } from "@/domain/dates";
import {
  formatDecimal,
  formatMoney,
  formatPercentage,
  formatQuantity,
  toDecimal,
} from "@/domain/money";
import { formatCuit, isValidCuit } from "@/domain/tax-id";
import { formatDocNumber } from "@/domain/customer";
import { UNIT_CODES } from "@/domain/import/types";
import { es, t, type TranslationKey } from "@/i18n/es";
import { unitName } from "@/lib/units";

import { PDF_FONT_FAMILY, registerPdfFonts, sanitizePdfText } from "./fonts";
import { breakAnywhere } from "./text";
import type { PrintableDocument, PrintableItem, PrintableReference } from "./types";

// ---------------------------------------------------------------------------
// Texts
// ---------------------------------------------------------------------------

function documentName(type: PrintableReference["type"]): string {
  return type in es.pdf.documentNames
    ? t(`pdf.documentNames.${type as keyof typeof es.pdf.documentNames}`)
    : type;
}

/** "Factura B 0003-00000123" (letter only for A / B). */
export function referenceText(reference: Pick<PrintableReference, "type" | "letter" | "number">) {
  const letter = reference.letter === "X" ? "" : ` ${reference.letter}`;
  const number = reference.number === null ? "" : ` ${reference.number}`;
  return `${documentName(reference.type)}${letter}${number}`;
}

function unitText(code: string): string {
  return (UNIT_CODES as readonly string[]).includes(code)
    ? t(`pdf.units.${code}` as TranslationKey)
    : code;
}

export function cuitText(taxId: string): string {
  try {
    return formatCuit(taxId);
  } catch {
    return taxId;
  }
}

/**
 * Ingresos Brutos number: in most provinces (Buenos Aires included, ARBA) it is the CUIT, so a
 * valid CUIT prints as one ("30-71583246-8"); any other registration number prints as typed.
 */
export function grossIncomeText(value: string): string {
  return isValidCuit(value) ? formatCuit(value) : value.trim();
}

function amountText(value: string): string {
  return formatDecimal(value, 2);
}

function discountText(value: string | undefined): string {
  return value === undefined || toDecimal(value).isZero() ? "" : formatPercentage(value);
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const INK = "#1c1917";
const MUTED = "#57534e";
const LINE = "#a8a29e";
const HAIRLINE = "#e7e5e4";
const HEADER_FILL = "#f5f5f4";
const ALERT = "#b91c1c";
export const PAGE_PADDING = 28;
const LETTER_BOX = 46;
/** A4 height and width in points. */
export const A4_HEIGHT = 841.89;
const A4_WIDTH = 595.28;
/** Left footer text: the page width minus the page number box (120) and a gap. */
const FOOTER_TEXT_WIDTH = A4_WIDTH - 2 * PAGE_PADDING - 130;

export const styles = StyleSheet.create({
  page: {
    paddingTop: PAGE_PADDING,
    paddingBottom: PAGE_PADDING + 18,
    paddingHorizontal: PAGE_PADDING,
    fontFamily: PDF_FONT_FAMILY,
    fontSize: 8.5,
    color: INK,
    lineHeight: 1.3,
  },
  bold: { fontFamily: PDF_FONT_FAMILY, fontWeight: 700 },
  muted: { color: MUTED },
  copyLabel: {
    textAlign: "center",
    fontFamily: PDF_FONT_FAMILY,
    fontWeight: 700,
    fontSize: 9,
    letterSpacing: 2,
    borderWidth: 1,
    borderColor: INK,
    borderBottomWidth: 0,
    paddingVertical: 3,
  },
  header: {
    flexDirection: "row",
    borderWidth: 1,
    borderColor: INK,
    minHeight: 104,
    position: "relative",
  },
  headerHalf: { width: "50%", paddingVertical: 10, paddingHorizontal: 12 },
  headerLeft: { paddingRight: LETTER_BOX / 2 + 14 },
  headerRight: { paddingLeft: LETTER_BOX / 2 + 18, borderLeftWidth: 1, borderLeftColor: INK },
  companyName: { fontFamily: PDF_FONT_FAMILY, fontWeight: 700, fontSize: 14, marginBottom: 6, lineHeight: 1.15 },
  letterBox: {
    position: "absolute",
    top: -1,
    left: "50%",
    marginLeft: -LETTER_BOX / 2,
    width: LETTER_BOX,
    height: LETTER_BOX + 10,
    borderWidth: 1,
    borderColor: INK,
    backgroundColor: "#ffffff",
    alignItems: "center",
    justifyContent: "center",
  },
  letter: { fontFamily: PDF_FONT_FAMILY, fontWeight: 700, fontSize: 28, lineHeight: 1 },
  voucherCode: { fontSize: 6.5, fontFamily: PDF_FONT_FAMILY, fontWeight: 700, marginTop: 3 },
  docTitle: { fontFamily: PDF_FONT_FAMILY, fontWeight: 700, fontSize: 15, lineHeight: 1.2, marginBottom: 3 },
  docNumber: { fontFamily: PDF_FONT_FAMILY, fontWeight: 700, fontSize: 11, marginBottom: 6 },
  notValid: { fontFamily: PDF_FONT_FAMILY, fontWeight: 700, fontSize: 7.5, marginBottom: 6, color: MUTED },
  fieldRow: { flexDirection: "row", marginBottom: 1.5 },
  fieldLabel: { color: MUTED, marginRight: 3 },
  box: { borderWidth: 1, borderColor: INK, borderTopWidth: 0, padding: 8 },
  customerGrid: { flexDirection: "row" },
  customerColumn: { width: "50%", paddingRight: 8 },
  referenceBox: {
    borderWidth: 1,
    borderColor: INK,
    borderTopWidth: 0,
    paddingVertical: 5,
    paddingHorizontal: 8,
  },
  // The margin is on the header, not on the table: the header repeats on every page (`fixed`)
  // and the gap keeps its top border from doubling the bottom border of the page header.
  table: {},
  tableHeader: {
    marginTop: 10,
    flexDirection: "row",
    backgroundColor: HEADER_FILL,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: INK,
    fontFamily: PDF_FONT_FAMILY,
    fontWeight: 700,
    fontSize: 7.5,
  },
  row: { flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: HAIRLINE },
  cell: { paddingVertical: 4, paddingHorizontal: 3 },
  codeCell: { fontSize: 7.5 },
  right: { textAlign: "right" },
  center: { textAlign: "center" },
  totalsArea: { flexDirection: "row", marginTop: 10, alignItems: "flex-start" },
  totalsLeft: { flexGrow: 1, flexBasis: 0, paddingRight: 16 },
  totalsBox: { width: 220, borderWidth: 1, borderColor: INK },
  totalsLine: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 3,
    paddingHorizontal: 8,
  },
  grandTotal: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderTopWidth: 1,
    borderTopColor: INK,
    backgroundColor: HEADER_FILL,
    fontFamily: PDF_FONT_FAMILY,
    fontWeight: 700,
    fontSize: 11,
  },
  transparency: { borderWidth: 0.75, borderColor: LINE, padding: 6 },
  transparencyTitle: { fontFamily: PDF_FONT_FAMILY, fontWeight: 700, fontSize: 7.5, marginBottom: 3 },
  notes: { marginTop: 10, borderWidth: 0.75, borderColor: LINE, padding: 6 },
  sectionTitle: { fontFamily: PDF_FONT_FAMILY, fontWeight: 700, fontSize: 7.5, marginBottom: 2, color: MUTED },
  fiscalFooter: {
    flexDirection: "row",
    marginTop: 14,
    borderTopWidth: 1,
    borderTopColor: INK,
    paddingTop: 8,
    alignItems: "center",
  },
  qr: { width: 86, height: 86 },
  fiscalMiddle: { flexGrow: 1, flexBasis: 0, paddingHorizontal: 12 },
  fiscalRight: { width: 170 },
  caeLine: { flexDirection: "row", justifyContent: "space-between", marginBottom: 3 },
  arcaTitle: { fontFamily: PDF_FONT_FAMILY, fontWeight: 700, fontSize: 10, marginBottom: 3 },
  demoLegend: {
    marginTop: 8,
    borderWidth: 1,
    borderColor: ALERT,
    color: ALERT,
    padding: 5,
    fontFamily: PDF_FONT_FAMILY,
    fontWeight: 700,
    fontSize: 8,
    textAlign: "center",
  },
  watermarkArea: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  watermark: {
    width: 520,
    textAlign: "center",
    fontFamily: PDF_FONT_FAMILY,
    fontWeight: 700,
    fontSize: 32,
    lineHeight: 1.25,
    color: ALERT,
    opacity: 0.14,
    transform: "rotate(-35deg)",
  },
  signatures: { flexDirection: "row", marginTop: 46, justifyContent: "space-between" },
  signature: { width: "30%", borderTopWidth: 0.75, borderTopColor: INK, paddingTop: 3 },
  footerLine: {
    position: "absolute",
    bottom: PAGE_PADDING + 4,
    left: PAGE_PADDING,
    right: PAGE_PADDING,
    borderTopWidth: 0.5,
    borderTopColor: LINE,
  },
  // `top`, not `bottom`: react-pdf misplaces a `render` text anchored at the bottom (it
  // ended up at y = -2970, off the page).
  footerText: {
    position: "absolute",
    top: A4_HEIGHT - PAGE_PADDING + 2,
    fontSize: 7,
    color: MUTED,
  },
});

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

export function Field({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.fieldRow}>
      <Text>
        <Text style={styles.fieldLabel}>{label}: </Text>
        <Text>{value}</Text>
      </Text>
    </View>
  );
}

function Header({ data }: { data: PrintableDocument }) {
  const { company } = data;
  const fiscal = data.voucherCode !== null;
  return (
    <View fixed>
      {fiscal ? <Text style={styles.copyLabel}>{t("pdf.original")}</Text> : null}
      <View style={styles.header}>
        <View style={[styles.headerHalf, styles.headerLeft]}>
          <Text style={styles.companyName}>{company.legalName}</Text>
          <Field label={t("pdf.company.legalName")} value={company.legalName} />
          {company.address ? <Field label={t("pdf.company.address")} value={company.address} /> : null}
          <Field
            label={t("pdf.company.vatCondition")}
            value={t(`customers.vatConditions.${company.vatCondition}`)}
          />
          {company.phone ? <Field label={t("pdf.company.phone")} value={company.phone} /> : null}
          {company.email ? <Field label={t("pdf.company.email")} value={company.email} /> : null}
        </View>
        <View style={[styles.headerHalf, styles.headerRight]}>
          <Text style={styles.docTitle}>{t(`pdf.titles.${data.type}`)}</Text>
          <Text style={styles.docNumber}>
            {data.number === null ? t("pdf.noNumber") : t("pdf.number", { number: data.number })}
          </Text>
          {fiscal ? null : <Text style={styles.notValid}>{t("pdf.notValidAsInvoice")}</Text>}
          <Field label={t("pdf.issueDate")} value={formatIsoDate(data.issueDate)} />
          <Field label={t("pdf.company.cuit")} value={cuitText(company.taxId)} />
          {company.grossIncomeNumber ? (
            <Field
              label={t("pdf.company.grossIncome")}
              value={grossIncomeText(company.grossIncomeNumber)}
            />
          ) : null}
          {company.activityStartDate ? (
            <Field
              label={t("pdf.company.activityStart")}
              value={formatIsoDate(company.activityStartDate)}
            />
          ) : null}
        </View>
        <View style={styles.letterBox}>
          <Text style={styles.letter}>{data.letter}</Text>
          {data.voucherCode === null ? null : (
            <Text style={styles.voucherCode}>
              {t("pdf.voucherCode", { code: data.voucherCode })}
            </Text>
          )}
        </View>
      </View>
    </View>
  );
}

function CustomerBlock({ data }: { data: PrintableDocument }) {
  const { customer } = data;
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
          {data.saleCondition ? (
            <Field
              label={t("pdf.customer.saleCondition")}
              value={t(`arca.paymentTerms.${data.saleCondition}`)}
            />
          ) : null}
        </View>
      </View>
    </View>
  );
}

function References({ data }: { data: PrintableDocument }) {
  const lines: string[] = [];
  if (data.associatedDocument !== null) {
    lines.push(
      t("pdf.associatedDocument", {
        document: referenceText(data.associatedDocument),
        date: formatIsoDate(data.associatedDocument.date),
      }),
    );
  }
  if (data.originDocument !== null) {
    lines.push(
      t("pdf.originDocument", {
        document: referenceText(data.originDocument),
        date: formatIsoDate(data.originDocument.date),
      }),
    );
  }
  if (data.stockpileDelivery) lines.push(t("pdf.stockpileDelivery"));
  if (lines.length === 0) return null;
  return (
    <View style={styles.referenceBox}>
      {lines.map((line) => (
        <Text key={line} style={styles.bold}>
          {line}
        </Text>
      ))}
    </View>
  );
}

interface Column {
  key: string;
  label: string;
  width?: number;
  align?: "right" | "center";
  /** Breaks between any two characters (narrow column with long values). */
  breakAnywhere?: boolean;
  value: (item: PrintableItem) => string;
}

function columnsFor(data: PrintableDocument): Column[] {
  // Codes of up to 40 characters wrap inside the column (about 12 characters per line).
  const code: Column = {
    key: "code",
    label: t("pdf.columns.code"),
    width: 60,
    breakAnywhere: true,
    value: (i) => i.code,
  };
  const description: Column = {
    key: "description",
    label: t("pdf.columns.description"),
    value: (i) => i.description,
  };
  const quantity: Column = {
    key: "quantity",
    label: t("pdf.columns.quantity"),
    width: 48,
    align: "right",
    value: (i) => formatQuantity(i.quantity),
  };
  const unit: Column = {
    key: "unit",
    label: t("pdf.columns.unit"),
    width: 40,
    align: "center",
    value: (i) => unitText(i.unitCode),
  };
  if (data.priceMode === "none") {
    return [{ ...code, width: 80 }, description, { ...quantity, width: 64 }, { ...unit, width: 60 }];
  }
  const unitPrice: Column = {
    key: "unitPrice",
    label: t(data.priceMode === "net" ? "pdf.columns.unitPriceNet" : "pdf.columns.unitPrice"),
    width: 66,
    align: "right",
    value: (i) => (i.unitPrice === undefined ? "" : amountText(i.unitPrice)),
  };
  const discount: Column = {
    key: "discount",
    label: t("pdf.columns.discount"),
    width: 38,
    align: "right",
    value: (i) => discountText(i.discountPct),
  };
  const vatRate: Column = {
    key: "vatRate",
    label: t("pdf.columns.vatRate"),
    width: 38,
    align: "right",
    value: (i) => (i.vatRate === undefined ? "" : formatPercentage(i.vatRate)),
  };
  const amount: Column = {
    key: "amount",
    label: t(data.priceMode === "net" ? "pdf.columns.subtotalNet" : "pdf.columns.amount"),
    width: 72,
    align: "right",
    value: (i) => (i.amount === undefined ? "" : amountText(i.amount)),
  };
  return data.priceMode === "net"
    ? [code, description, quantity, unit, unitPrice, discount, vatRate, amount]
    : [code, description, quantity, unit, unitPrice, discount, amount];
}

function cellStyle(column: Column) {
  return [
    styles.cell,
    column.width === undefined ? { flexGrow: 1, flexBasis: 0 } : { width: column.width },
    column.align === "right" ? styles.right : column.align === "center" ? styles.center : {},
  ];
}

function ItemsTable({ data }: { data: PrintableDocument }) {
  const columns = columnsFor(data);
  return (
    <View style={styles.table}>
      <View style={styles.tableHeader} fixed>
        {columns.map((column) => (
          <Text key={column.key} style={cellStyle(column)}>
            {column.label}
          </Text>
        ))}
      </View>
      {data.items.map((item, index) => (
        <View key={index} style={styles.row} wrap={false}>
          {columns.map((column) => (
            <Text
              key={column.key}
              style={[...cellStyle(column), column.breakAnywhere ? styles.codeCell : {}]}
            >
              {column.breakAnywhere ? breakAnywhere(column.value(item)) : column.value(item)}
            </Text>
          ))}
        </View>
      ))}
    </View>
  );
}

function TotalsLine({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.totalsLine}>
      <Text style={styles.muted}>{label}</Text>
      <Text>{value}</Text>
    </View>
  );
}

function Totals({ data }: { data: PrintableDocument }) {
  const { totals } = data;
  if (totals === null) return null;
  const fiscal = data.voucherCode !== null;

  let left: ReactNode = null;
  if (data.priceMode === "vat_included" && fiscal) {
    left = (
      <View style={styles.transparency}>
        <Text style={styles.transparencyTitle}>{t("pdf.transparency.title")}</Text>
        <Text>
          <Text style={styles.muted}>{t("pdf.transparency.vatContained")}: </Text>
          <Text style={styles.bold}>{formatMoney(totals.vatAmount)}</Text>
        </Text>
        <Text>
          <Text style={styles.muted}>{t("pdf.transparency.otherTaxes")}: </Text>
          <Text>{formatMoney("0")}</Text>
        </Text>
      </View>
    );
  } else if (data.type === "quote") {
    left = (
      <View>
        <Text style={styles.bold}>
          {t("pdf.quoteValidity", { days: data.validityDays ?? "" })}
        </Text>
        {data.priceMode === "vat_included" ? (
          <Text style={styles.muted}>{t("pdf.pricesIncludeVat")}</Text>
        ) : null}
      </View>
    );
  }

  return (
    <View style={styles.totalsArea} wrap={false}>
      <View style={styles.totalsLeft}>{left}</View>
      <View style={styles.totalsBox}>
        {data.priceMode === "net" ? (
          <>
            <TotalsLine label={t("pdf.totals.net")} value={formatMoney(totals.netAmount)} />
            {totals.vatBreakdown.map((line) => (
              <TotalsLine
                key={line.vatRate}
                label={t("pdf.totals.vat", { rate: formatPercentage(line.vatRate) })}
                value={formatMoney(line.vatAmount)}
              />
            ))}
          </>
        ) : null}
        <View
          style={[styles.grandTotal, data.priceMode === "net" ? {} : { borderTopWidth: 0 }]}
        >
          <Text>{t("pdf.totals.total")}</Text>
          <Text>{formatMoney(totals.total)}</Text>
        </View>
      </View>
    </View>
  );
}

/** T17: "Saldo pendiente de acopio luego de esta entrega", one line per delivered article. */
function StockpileBalance({ data }: { data: PrintableDocument }) {
  const lines = data.stockpileBalance ?? [];
  if (lines.length === 0) return null;
  return (
    <View style={styles.notes} wrap={false}>
      <Text style={styles.sectionTitle}>{t("pdf.stockpileBalance.title")}</Text>
      {lines.map((line) => (
        <Text key={line.code}>
          {t("pdf.stockpileBalance.line", {
            code: line.code,
            description: line.description,
            quantity: formatQuantity(line.pending),
            unit: unitName(line.unitCode, line.pending),
          })}
        </Text>
      ))}
    </View>
  );
}

function Notes({ notes }: { notes: string | null }) {
  if (notes === null || notes.trim() === "") return null;
  return (
    <View style={styles.notes} wrap={false}>
      <Text style={styles.sectionTitle}>{t("pdf.notes")}</Text>
      <Text>{notes}</Text>
    </View>
  );
}

function FiscalFooter({ data, qrImage }: { data: PrintableDocument; qrImage: string | null }) {
  const { authorization } = data;
  if (authorization === null) return null;
  return (
    <View wrap={false}>
      <View style={styles.fiscalFooter}>
        {qrImage === null ? null : (
          // react-pdf's Image (a PDF XObject) has no alt prop; the rule targets HTML <img>.
          // eslint-disable-next-line jsx-a11y/alt-text
          <Image style={styles.qr} src={qrImage} />
        )}
        <View style={styles.fiscalMiddle}>
          <Text style={styles.arcaTitle}>{t("pdf.arca.authorized")}</Text>
          <Text style={[styles.muted, { fontSize: 7 }]}>{t("pdf.arca.disclaimer")}</Text>
        </View>
        <View style={styles.fiscalRight}>
          <View style={styles.caeLine}>
            <Text style={styles.bold}>{t("pdf.arca.cae")}</Text>
            <Text>{authorization.cae}</Text>
          </View>
          <View style={styles.caeLine}>
            <Text style={styles.bold}>{t("pdf.arca.caeDueDate")}</Text>
            <Text>{formatIsoDate(authorization.caeDueDate)}</Text>
          </View>
        </View>
      </View>
      {data.demo ? <Text style={styles.demoLegend}>{t("pdf.demoLegend")}</Text> : null}
    </View>
  );
}

function Signatures() {
  return (
    <View wrap={false}>
      <Text style={[styles.bold, { marginTop: 16 }]}>{t("pdf.receiver.title")}</Text>
      <View style={styles.signatures}>
        <Text style={styles.signature}>{t("pdf.receiver.signature")}</Text>
        <Text style={styles.signature}>{t("pdf.receiver.name")}</Text>
        <Text style={styles.signature}>{t("pdf.receiver.dni")}</Text>
      </View>
    </View>
  );
}

function Watermark({ data }: { data: PrintableDocument }) {
  const text = data.demo ? t("pdf.demoWatermark") : data.draft ? t("pdf.draft") : null;
  if (text === null) return null;
  return (
    <View style={styles.watermarkArea} fixed>
      <Text style={styles.watermark}>{text}</Text>
    </View>
  );
}

function PageFooter({ data }: { data: PrintableDocument }) {
  return (
    <>
      <View style={styles.footerLine} fixed />
      <Text
        style={[
          styles.footerText,
          // One line: the document first, a long company name is cut with "…".
          { left: PAGE_PADDING, width: FOOTER_TEXT_WIDTH, maxLines: 1, textOverflow: "ellipsis" },
        ]}
        fixed
      >
        {`${referenceText(data)} · ${data.company.legalName}`}
      </Text>
      <Text
        style={[styles.footerText, { right: PAGE_PADDING, width: 120, textAlign: "right" }]}
        fixed
        render={({ pageNumber, totalPages }) =>
          t("pdf.page", { page: pageNumber, pages: totalPages })
        }
      />
    </>
  );
}

function DocumentPdf({ data, qrImage }: { data: PrintableDocument; qrImage: string | null }) {
  const title = referenceText(data);
  return (
    <Document title={title} author={data.company.legalName} creator={t("app.name")} language="es-AR">
      <Page size="A4" style={styles.page}>
        <Watermark data={data} />
        <Header data={data} />
        <CustomerBlock data={data} />
        <References data={data} />
        <ItemsTable data={data} />
        <Totals data={data} />
        <StockpileBalance data={data} />
        <Notes notes={data.notes} />
        {data.type === "delivery_note" ? <Signatures /> : null}
        <FiscalFooter data={data} qrImage={qrImage} />
        <PageFooter data={data} />
      </Page>
    </Document>
  );
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** Every text of the data through `sanitizePdfText` (characters the font lacks become "?"). */
export function sanitizePrintable<T>(value: T): T {
  if (typeof value === "string") return sanitizePdfText(value) as T;
  if (Array.isArray(value)) return value.map((entry) => sanitizePrintable(entry)) as T;
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, sanitizePrintable(entry)]),
    ) as T;
  }
  return value;
}

/** QR as a PNG data URL, sized for print. */
export function qrImageDataUrl(url: string): Promise<string> {
  return QRCode.toDataURL(url, { errorCorrectionLevel: "M", margin: 0, width: 360 });
}

/** Renders the A4 PDF of a document. Server only (Node), no headless browser. */
export async function renderDocumentPdf(data: PrintableDocument): Promise<Uint8Array> {
  registerPdfFonts();
  const qrImage =
    data.authorization === null ? null : await qrImageDataUrl(data.authorization.qrUrl);
  const buffer = await renderToBuffer(
    <DocumentPdf data={sanitizePrintable(data)} qrImage={qrImage} />,
  );
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

/** `Factura-B-0003-00000123.pdf`, `Remito-0001-00000042.pdf`, `Presupuesto-borrador.pdf`. */
export function pdfFileName(data: Pick<PrintableDocument, "type" | "letter" | "number">): string {
  const parts: string[] = [t(`pdf.fileNames.${data.type}`)];
  if (data.letter !== "X") parts.push(data.letter);
  parts.push(data.number ?? t("pdf.fileNames.draft"));
  return `${parts.join("-")}.pdf`;
}
