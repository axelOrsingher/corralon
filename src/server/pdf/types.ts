import type {
  CustomerDocType,
  DocumentLetter,
  DocumentType,
  PaymentTerm,
  VatCondition,
  VatRate,
} from "@/domain/types";
import type { PdfDocumentType } from "@/domain/document-pdf";

/**
 * Everything a PDF shows, as plain data: no database rows, no React. Built by
 * `toPrintableDocument` from the documents service output (or by hand in tests) and drawn
 * by `renderDocumentPdf`. Amounts and quantities are canonical decimal strings; dates are
 * `YYYY-MM-DD`. Texts are formatted by the renderer (src/i18n/es.ts).
 */
export interface PrintableDocument {
  type: PdfDocumentType;
  /** A / B for fiscal documents, X for quotes and delivery notes. */
  letter: DocumentLetter;
  /** ARCA voucher type ("01", "06", "03", "08"); null for non-fiscal documents. */
  voucherCode: string | null;
  /** `0003-00000123`; null for a draft. */
  number: string | null;
  issueDate: string;
  /** A quote or delivery note that was not issued yet: printed with a "BORRADOR" mark. */
  draft: boolean;
  /**
   * The invoice was authorized by the mock authorizer (demo): printed with a visible
   * "not valid as an invoice" watermark and legend.
   */
  demo: boolean;
  company: PrintableCompany;
  customer: PrintableCustomer;
  /**
   * How prices are shown: `net` (A documents and quotes for A customers: unit prices and
   * subtotals without VAT, then net, VAT per rate and total), `vat_included` (B documents
   * and quotes for B customers: final prices) or `none` (delivery notes).
   */
  priceMode: "net" | "vat_included" | "none";
  items: PrintableItem[];
  /** Null for delivery notes. */
  totals: PrintableTotals | null;
  /** Credit notes: the invoice they revert. */
  associatedDocument: PrintableReference | null;
  /** Delivery notes: the document they deliver (invoice, quote...). */
  originDocument: PrintableReference | null;
  /** Delivery notes: the goods come out of a stockpile (acopio) paid in advance. */
  stockpileDelivery?: boolean;
  /**
   * Stockpile deliveries (T17): what the customer still had pending of each delivered article
   * right after this delivery. Omitted when not known.
   */
  stockpileBalance?: PrintableStockpileBalance[];
  /** Quotes: days the prices are valid. */
  validityDays?: number;
  /** Invoices: "Condición de venta" (Contado / Cuenta corriente); null when not known. */
  saleCondition?: PaymentTerm | null;
  notes: string | null;
  /** Invoices and credit notes (always authorized when printed). */
  authorization: PrintableAuthorization | null;
}

export interface PrintableStockpileBalance {
  code: string;
  description: string;
  unitCode: string;
  /** numeric string, after this delivery. */
  pending: string;
}

export interface PrintableCompany {
  legalName: string;
  /** CUIT, digits only. */
  taxId: string;
  vatCondition: VatCondition;
  /** Optional until the company table has these columns (T11); omitted when missing. */
  address?: string | null;
  /** Gross income (Ingresos Brutos) registration number. */
  grossIncomeNumber?: string | null;
  /** `YYYY-MM-DD`. */
  activityStartDate?: string | null;
  phone?: string | null;
  email?: string | null;
}

export interface PrintableCustomer {
  name: string;
  docType: CustomerDocType | null;
  /** Digits only, as stored. */
  docNumber: string | null;
  vatCondition: VatCondition;
  address: string | null;
}

export interface PrintableItem {
  code: string;
  description: string;
  quantity: string;
  unitCode: string;
  /** Per `priceMode`: net or VAT included; absent for delivery notes. */
  unitPrice?: string;
  discountPct?: string;
  vatRate?: VatRate;
  /** Line amount per `priceMode` (net subtotal, or VAT-included total that adds up exactly). */
  amount?: string;
}

export interface PrintableTotals {
  netAmount: string;
  vatAmount: string;
  total: string;
  vatBreakdown: { vatRate: VatRate; netAmount: string; vatAmount: string }[];
}

export interface PrintableReference {
  type: DocumentType;
  letter: DocumentLetter;
  /** `0003-00000123`, or null when the referenced document has no number. */
  number: string | null;
  date: string;
}

export interface PrintableAuthorization {
  /** 14 digits. */
  cae: string;
  /** `YYYY-MM-DD`. */
  caeDueDate: string;
  /** ARCA QR URL (`buildArcaQrUrl`). */
  qrUrl: string;
}
