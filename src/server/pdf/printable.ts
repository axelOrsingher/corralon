import { formatDocumentNumber } from "@/domain/document-conversion";
import {
  type PdfDocumentType,
  QUOTE_VALIDITY_DAYS,
  pdfUnavailableReason,
} from "@/domain/document-pdf";
import { invoiceLetter } from "@/domain/invoice-letter";
import { normalizeVatRate, unitPriceWithVat } from "@/domain/totals";
import type { MonotaxInvoiceLetter } from "@/domain/types";
import { vatIncludedLineTotals } from "@/domain/vat-included-lines";
import type { CustomerDocType, VatCondition } from "@/domain/types";
import { arcaVoucherType } from "@/server/arca/codes";
import { buildArcaQrUrl } from "@/server/arca/qr";
import { customerDocument } from "@/server/arca/request";
import {
  ARCA_DOC_TYPES,
  ARCA_RECEPTOR_VAT_CONDITIONS,
  type AuthorizationRequest,
} from "@/server/arca/types";
import type { DocumentDetail, DocumentSummary } from "@/server/services/documents";

import { DocumentPdfError } from "./errors";
import type {
  PrintableAuthorization,
  PrintableCompany,
  PrintableDocument,
  PrintableItem,
  PrintableReference,
} from "./types";

/** What the mapper reads from a document (the documents service `getDocument` output). */
export type PrintableSource = Pick<
  DocumentDetail,
  | "type"
  | "letter"
  | "pointOfSale"
  | "number"
  | "date"
  | "status"
  | "netAmount"
  | "vatAmount"
  | "total"
  | "isStockpile"
  | "notes"
  | "cae"
  | "caeDueDate"
  | "customer"
  | "items"
  | "vatBreakdown"
> & {
  /** Invoices: "Condición de venta" (cash / current account). Optional for older callers. */
  paymentTerm?: DocumentDetail["paymentTerm"];
  origin: Pick<
    DocumentSummary,
    "type" | "letter" | "pointOfSale" | "number" | "date" | "isStockpile"
  > | null;
};

/**
 * The company as the mapper needs it. `getCompanySettings` output fits as is; address, gross
 * income number and activity start date are optional so this compiles before and after the
 * company table has those columns, and the PDF omits whatever is missing.
 */
export type PrintableCompanyInput = PrintableCompany & {
  /** Decides how a quote shows prices (as the invoice would: A net, B with VAT). */
  monotaxInvoiceLetter: MonotaxInvoiceLetter;
};

/**
 * The voucher as ARCA authorized it: the `request` of the authorized attempt
 * (`document_authorization_attempts`, read by `getAuthorizedRequest`). A reprint takes the QR
 * and the customer's fiscal identity (document type and number, VAT condition) from here, not
 * from today's customer row, so it always matches what ARCA has.
 */
export type AuthorizedVoucher = Pick<
  AuthorizationRequest,
  "voucherType" | "pointOfSale" | "number" | "issueDate" | "customer" | "amounts"
>;

export interface PrintableOptions {
  /**
   * Fiscal documents print with the "not valid as an invoice — DEMO" watermark and legend:
   * `isDemoAuthorization(...)` (src/domain/document-pdf.ts), which `buildDocumentPdf` resolves
   * from who authorized the document. Takes precedence over `arcaMode`.
   */
  demo?: boolean;
  /**
   * @deprecated Today's `ARCA_MODE` says nothing about who authorized an old document; pass
   * `demo`. Kept for callers of the first version: `mock` means demo.
   */
  arcaMode?: "mock" | "real";
  /** The authorized attempt's request; null / absent falls back to the current customer. */
  authorizedVoucher?: AuthorizedVoucher | null;
}

const DOC_TYPE_OF_ARCA: Record<number, CustomerDocType | null> = {
  [ARCA_DOC_TYPES.cuit]: "cuit",
  [ARCA_DOC_TYPES.dni]: "dni",
  [ARCA_DOC_TYPES.none]: null,
};

const VAT_CONDITION_OF_ARCA = new Map<number, VatCondition>(
  Object.entries(ARCA_RECEPTOR_VAT_CONDITIONS).map(([condition, id]) => [
    id,
    condition as VatCondition,
  ]),
);

/**
 * The customer block: name and address from the current customer; document and VAT condition
 * as authorized (when the voucher is known and its codes are ours), else the current ones.
 */
function customerBlock(
  customer: PrintableSource["customer"],
  voucher: AuthorizedVoucher | null,
): PrintableDocument["customer"] {
  const current = {
    name: customer.legalName,
    docType: customer.docType,
    docNumber: customer.docNumber,
    vatCondition: customer.vatCondition,
    address: customer.address,
  };
  if (voucher === null) return current;
  const docType = DOC_TYPE_OF_ARCA[voucher.customer.docType];
  const vatCondition = VAT_CONDITION_OF_ARCA.get(voucher.customer.vatConditionId);
  return {
    ...current,
    ...(docType === undefined
      ? {}
      : { docType, docNumber: docType === null ? null : voucher.customer.docNumber }),
    ...(vatCondition === undefined ? {} : { vatCondition }),
  };
}

function reference(
  origin: NonNullable<PrintableSource["origin"]> | null,
): PrintableReference | null {
  if (origin === null) return null;
  return {
    type: origin.type,
    letter: origin.letter,
    number: origin.number === null ? null : formatDocumentNumber(origin.pointOfSale, origin.number),
    date: origin.date,
  };
}

function companyBlock(company: PrintableCompanyInput): PrintableCompany {
  return {
    legalName: company.legalName,
    taxId: company.taxId,
    vatCondition: company.vatCondition,
    address: company.address ?? null,
    grossIncomeNumber: company.grossIncomeNumber ?? null,
    activityStartDate: company.activityStartDate ?? null,
    phone: company.phone ?? null,
    email: company.email ?? null,
  };
}

function authorization(
  source: PrintableSource,
  type: "invoice" | "credit_note",
  letter: "A" | "B",
  company: PrintableCompanyInput,
  voucher: AuthorizedVoucher | null,
): PrintableAuthorization {
  if (source.cae === null || source.caeDueDate === null || source.number === null) {
    throw new DocumentPdfError("missing_authorization");
  }
  // What ARCA authorized; without the attempt (data from before the log), the document and
  // its current customer, as the request was built (`customerDocument`).
  const qr =
    voucher === null
      ? {
          issueDate: source.date,
          pointOfSale: source.pointOfSale,
          voucherType: arcaVoucherType(type, letter),
          number: source.number,
          total: source.total,
          ...customerDocument(source.customer),
        }
      : {
          issueDate: voucher.issueDate,
          pointOfSale: voucher.pointOfSale,
          voucherType: voucher.voucherType,
          number: voucher.number,
          total: voucher.amounts.total,
          docType: voucher.customer.docType,
          docNumber: voucher.customer.docNumber,
        };
  return {
    cae: source.cae,
    caeDueDate: source.caeDueDate,
    qrUrl: buildArcaQrUrl({
      issueDate: qr.issueDate,
      issuerCuit: company.taxId,
      pointOfSale: qr.pointOfSale,
      voucherType: qr.voucherType,
      number: qr.number,
      total: qr.total,
      customerDocType: qr.docType,
      customerDocNumber: qr.docNumber,
      cae: source.cae,
    }),
  };
}

function items(source: PrintableSource, priceMode: PrintableDocument["priceMode"]): PrintableItem[] {
  const base = source.items.map((item) => ({
    code: item.articleCode,
    description: item.description,
    quantity: item.quantity,
    unitCode: item.unitCode,
  }));
  if (priceMode === "none") return base;
  if (priceMode === "net") {
    return source.items.map((item, index) => ({
      ...base[index]!,
      unitPrice: item.unitPrice,
      discountPct: item.discountPct,
      vatRate: normalizeVatRate(item.vatRate),
      amount: item.subtotal,
    }));
  }
  // Line totals that add up exactly to the document total (not unit price with VAT x qty).
  const amounts = vatIncludedLineTotals(source.items);
  return source.items.map((item, index) => ({
    ...base[index]!,
    unitPrice: unitPriceWithVat(item.unitPrice, item.vatRate),
    discountPct: item.discountPct,
    vatRate: normalizeVatRate(item.vatRate),
    amount: amounts[index]!,
  }));
}

function priceModeOf(
  type: PdfDocumentType,
  source: PrintableSource,
  company: PrintableCompanyInput,
): PrintableDocument["priceMode"] {
  switch (type) {
    case "delivery_note":
      return "none";
    case "invoice":
    case "credit_note":
      return source.letter === "A" ? "net" : "vat_included";
    case "quote":
      // As the invoice for this customer would be: the letter follows the VAT condition.
      return invoiceLetter(source.customer.vatCondition, {
        companyVatCondition: company.vatCondition,
        monotaxInvoiceLetter: company.monotaxInvoiceLetter,
      }) === "A"
        ? "net"
        : "vat_included";
  }
}

/**
 * Maps a document of the documents service (plus the company) to the data of its PDF.
 * Throws `DocumentPdfError` when the document has no PDF (`pdfUnavailableReason`): above all,
 * an invoice or credit note without CAE does not exist for the customer.
 */
export function toPrintableDocument(
  source: PrintableSource,
  company: PrintableCompanyInput,
  options: PrintableOptions = {},
): PrintableDocument {
  const unavailable = pdfUnavailableReason(source.type, source.status);
  if (unavailable !== null) throw new DocumentPdfError(unavailable);
  // pdfUnavailableReason returned null, so the type is one with a layout.
  const type = source.type as PdfDocumentType;
  const fiscal = type === "invoice" || type === "credit_note";
  if (fiscal && source.letter !== "A" && source.letter !== "B") {
    throw new DocumentPdfError("missing_authorization");
  }

  const priceMode = priceModeOf(type, source, company);
  const origin = reference(source.origin);
  const voucher = fiscal ? (options.authorizedVoucher ?? null) : null;
  return {
    type,
    letter: source.letter,
    voucherCode: fiscal
      ? String(arcaVoucherType(type, source.letter as "A" | "B")).padStart(2, "0")
      : null,
    number:
      source.number === null ? null : formatDocumentNumber(source.pointOfSale, source.number),
    issueDate: source.date,
    draft: source.status === "draft",
    demo: fiscal && (options.demo ?? options.arcaMode === "mock"),
    company: companyBlock(company),
    customer: customerBlock(source.customer, voucher),
    priceMode,
    items: items(source, priceMode),
    totals:
      priceMode === "none"
        ? null
        : {
            netAmount: source.netAmount,
            vatAmount: source.vatAmount,
            total: source.total,
            vatBreakdown: source.vatBreakdown.map((line) => ({
              vatRate: normalizeVatRate(line.vatRate),
              netAmount: line.netAmount,
              vatAmount: line.vatAmount,
            })),
          },
    associatedDocument: type === "credit_note" ? origin : null,
    originDocument: type === "delivery_note" ? origin : null,
    stockpileDelivery:
      type === "delivery_note" && (source.isStockpile || source.origin?.isStockpile === true),
    validityDays: type === "quote" ? QUOTE_VALIDITY_DAYS : undefined,
    saleCondition: type === "invoice" ? (source.paymentTerm ?? null) : null,
    notes: source.notes,
    authorization: fiscal
      ? authorization(source, type, source.letter as "A" | "B", company, voucher)
      : null,
  };
}
