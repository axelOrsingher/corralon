import { formatDocumentNumber } from "@/domain/document-conversion";
import { formatIsoDate } from "@/domain/dates";
import { domainErrorKey } from "@/domain/errors";
import { formatQuantity } from "@/domain/money";
import { t } from "@/i18n/es";
import type { ArcaMessage, UnavailableReason } from "@/server/arca/types";
import type {
  FiscalDocumentResult,
  SaleDelivery,
  StockWarning,
} from "@/server/services/documents";

/**
 * What the counter screens show after issuing a document (T14). Built on the server from the
 * service result (types only are imported here, so client components can use them) and sent to
 * the client as plain data.
 */

/** UI state of an invoice or credit note after asking ARCA. */
export type FiscalOutcomeState =
  /** Has CAE: it exists for the customer. */
  | "authorized"
  /** Saved, waiting for ARCA (unreachable, or its answer lost): retry later. */
  | "pending"
  /** Saved and pending, but OUR processing failed after saving: retry THIS one, do not reissue. */
  | "processing_failed"
  /** ARCA rejected it: voided, no movement; the editor keeps the data to fix and retry. */
  | "rejected";

export interface WhatsAppLinkView {
  href: string | null;
  /** Spanish tooltip when there is no link. */
  disabledReason?: string;
}

export interface FiscalOutcome {
  kind: "fiscal";
  state: FiscalOutcomeState;
  documentId: number;
  /** "Factura A 0003-00000012", "Factura B (pendiente de CAE)". */
  label: string;
  /** "0003-00000012" when it has a number. */
  number: string | null;
  cae: string | null;
  /** dd/mm/yyyy. */
  caeDueDate: string | null;
  total: string;
  /** ARCA's errors (rejection) or observations, already as "code: message". */
  messages: string[];
  /** Why ARCA could not answer, when pending. */
  unavailableText: string | null;
}

/** "Factura A 0003-00000012" (or without number while it has none). */
export function fiscalLabel(result: Pick<FiscalDocumentResult, "type" | "letter" | "pointOfSale" | "number">): string {
  const name = t(`pdf.documentNames.${result.type}`);
  const number = result.number === null ? "" : ` ${formatDocumentNumber(result.pointOfSale, result.number)}`;
  return `${name} ${result.letter}${number}`;
}

function messageText(message: ArcaMessage): string {
  return `${message.code}: ${message.message}`;
}

function unavailableText(reason: UnavailableReason | null): string | null {
  if (reason === null) return null;
  return t(`arca.unavailableReasons.${reason}`);
}

/** Maps the invoicing service's result to the state the screen shows. */
export function fiscalOutcome(result: FiscalDocumentResult): FiscalOutcome {
  const state: FiscalOutcomeState =
    result.status === "authorized"
      ? "authorized"
      : result.status === "voided"
        ? "rejected"
        : result.processingFailed
          ? "processing_failed"
          : "pending";
  return {
    kind: "fiscal",
    state,
    documentId: result.id,
    label: fiscalLabel(result),
    number: result.number === null ? null : formatDocumentNumber(result.pointOfSale, result.number),
    cae: result.cae,
    caeDueDate: result.caeDueDate === null ? null : formatIsoDate(result.caeDueDate),
    total: result.total,
    messages: (state === "rejected" ? result.errors : [...result.errors, ...result.observations]).map(
      messageText,
    ),
    unavailableText: state === "pending" ? unavailableText(result.unavailableReason) : null,
  };
}

/** One "queda con stock negativo" line per article. */
export function stockWarningTexts(warnings: readonly StockWarning[]): string[] {
  return warnings.map((warning) =>
    t("stock.negativeStockWarning", {
      code: warning.articleCode,
      description: warning.description,
      stock: formatQuantity(warning.stock),
    }),
  );
}

/** A delivery note as the result screens name it. */
export interface NoteRef {
  id: number;
  pointOfSale: number;
  number: number | null;
}

/** "Remito 0003-00000012" (or "Remito" while it has no number). */
export function deliveryNoteLabel(note: Pick<NoteRef, "pointOfSale" | "number">): string {
  const name = t("pdf.documentNames.delivery_note");
  return note.number === null ? name : `${name} ${formatDocumentNumber(note.pointOfSale, note.number)}`;
}

/** What happened with "entregar ahora" of a sale. */
export interface DeliveryOutcome {
  /** `stored`: a reused request, described from the delivery notes the invoice has now. */
  status: SaleDelivery["status"] | "stored";
  /** Spanish sentence for the result screen; null when delivery was not asked. */
  text: string | null;
  deliveryNoteId: number | null;
  stockWarnings: string[];
}

export function deliveryOutcome(delivery: SaleDelivery, pointOfSale: number): DeliveryOutcome {
  switch (delivery.status) {
    case "not_requested":
      return { status: delivery.status, text: null, deliveryNoteId: null, stockWarnings: [] };
    case "delivered": {
      const note = delivery.deliveryNote;
      const number = note.number === null ? "" : formatDocumentNumber(pointOfSale, note.number);
      return {
        status: delivery.status,
        text: delivery.invoiceVoided
          ? t("counter.result.deliveredInvoiceVoided", { number })
          : delivery.beforeAuthorization
            ? t("stock.sale.deliveredBeforeAuthorization", { number })
            : t("stock.sale.delivered", { number }),
        deliveryNoteId: note.id,
        stockWarnings: stockWarningTexts(note.stockWarnings),
      };
    }
    case "nothing_to_deliver":
      return { status: delivery.status, text: t("stock.sale.nothingToDeliver"), deliveryNoteId: null, stockWarnings: [] };
    case "invoice_voided":
      return { status: delivery.status, text: t("stock.sale.invoiceVoided"), deliveryNoteId: null, stockWarnings: [] };
    case "failed":
      return {
        status: delivery.status,
        text: t("stock.sale.failed", {
          error: t(domainErrorKey(delivery.error.code), delivery.error.params),
        }),
        deliveryNoteId: null,
        stockWarnings: [],
      };
  }
}

/** A reused invoice: its delivery as it is stored now (never what the repeated submit asked). */
export function storedDeliveryOutcome(notes: readonly NoteRef[]): DeliveryOutcome {
  if (notes.length === 0) {
    return { status: "stored", text: t("counter.result.storedNoDelivery"), deliveryNoteId: null, stockWarnings: [] };
  }
  return {
    status: "stored",
    text: t("counter.result.storedDelivered", { labels: notes.map(deliveryNoteLabel).join(", ") }),
    deliveryNoteId: notes[0]!.id,
    stockWarnings: [],
  };
}

/** What the invoice has stored, read after the sale (null when it could not be read). */
export interface StoredSaleFacts {
  paymentTerm: "cash" | "account" | null;
  receiptIssued: boolean;
  deliveryNotes: NoteRef[];
}

export interface SaleOutcomeInput {
  invoice: FiscalDocumentResult;
  delivery: SaleDelivery;
  reused: boolean;
  /** The service could not read the delivery of a reused invoice. */
  deliveryUnknown: boolean;
  /** Delivery notes of an earlier, rejected submit of the same request that took the goods. */
  earlierDeliveryNotes: NoteRef[];
  facts: StoredSaleFacts | null;
}

/** The main action of the result screen. */
export type SaleNextStep =
  | { kind: "new" }
  /** Rejected and nothing left the yard: back to the same cart to fix and retry. */
  | { kind: "back_to_editor" }
  /**
   * Rejected, but the goods already left with this delivery note: invoice THAT note (editor in
   * origin mode). A new sale with the same cart would deliver them twice.
   */
  | { kind: "invoice_delivery_note"; note: NoteRef; label: string };

export type ReceiptState = "issued" | "on_authorization" | "missing" | "not_applicable" | "unknown";

export interface SaleOutcome {
  fiscal: FiscalOutcome;
  delivery: DeliveryOutcome;
  /** As stored on the invoice. */
  paymentTerm: "cash" | "account" | null;
  receipt: ReceiptState;
  reused: boolean;
  next: SaleNextStep;
  /**
   * What the main action becomes if the invoice ends up rejected (now, or after "reintentar" of
   * a pending one): invoice the delivery note that took the goods, or back to the editor.
   */
  ifRejected: Exclude<SaleNextStep, { kind: "new" }>;
  /**
   * The cart's goods already left the yard (this or an earlier submit) while the invoice does
   * not stand: if the clerk goes back to the editor, the cart is marked delivered and
   * "entregar ahora" / remito are off.
   */
  goodsLeftWith: { note: NoteRef; label: string } | null;
  /** Extra Spanish sentences (earlier delivery notes, unknown delivery, unreadable facts). */
  notices: string[];
}

/**
 * Maps what `issueSale` returned plus what is stored now to the result screen (DECISIONES 77):
 * a reused request tells the stored truth; a rejection after "entregar ahora" points at the
 * delivery note to invoice instead of the editor.
 */
export function saleOutcome(input: SaleOutcomeInput): SaleOutcome {
  const fiscal = fiscalOutcome(input.invoice);
  const notices: string[] = [];
  const facts = input.facts;
  const delivery = input.reused
    ? facts === null
      ? { status: "stored" as const, text: null, deliveryNoteId: null, stockWarnings: [] }
      : storedDeliveryOutcome(facts.deliveryNotes)
    : deliveryOutcome(input.delivery, input.invoice.pointOfSale);

  // The delivery note that took this cart's goods, if any: this sale's, the stored one of a
  // reused invoice, or the one of an earlier rejected submit of the same request.
  let takenWith: NoteRef | null = null;
  if (input.delivery.status === "delivered") {
    takenWith = {
      id: input.delivery.deliveryNote.id,
      pointOfSale: input.invoice.pointOfSale,
      number: input.delivery.deliveryNote.number,
    };
  } else if (input.reused && facts !== null && facts.deliveryNotes.length > 0) {
    takenWith = facts.deliveryNotes[0]!;
  }
  if (input.earlierDeliveryNotes.length > 0) {
    const labels = input.earlierDeliveryNotes.map(deliveryNoteLabel).join(", ");
    notices.push(
      fiscal.state === "rejected"
        ? t("counter.result.earlierDeliveryRejected", { labels })
        : t("counter.result.earlierDelivery", { labels }),
    );
    takenWith ??= input.earlierDeliveryNotes[0]!;
  }
  const goodsLeft = fiscal.state === "rejected" ? takenWith : null;
  if (input.deliveryUnknown) notices.push(t("counter.result.deliveryUnknown"));

  const paymentTerm = facts?.paymentTerm ?? input.invoice.paymentTerm;
  let receipt: ReceiptState;
  if (facts === null) {
    receipt = "unknown";
    notices.push(t("counter.result.factsUnknown"));
  } else if (facts.receiptIssued) {
    receipt = "issued";
  } else if (paymentTerm !== "cash" || fiscal.state === "rejected") {
    receipt = "not_applicable";
  } else if (fiscal.state === "authorized") {
    receipt = "missing";
  } else {
    receipt = "on_authorization";
  }

  const goodsLeftWith = goodsLeft === null ? null : { note: goodsLeft, label: deliveryNoteLabel(goodsLeft) };
  const ifRejected: SaleOutcome["ifRejected"] =
    takenWith !== null
      ? { kind: "invoice_delivery_note", note: takenWith, label: deliveryNoteLabel(takenWith) }
      : { kind: "back_to_editor" };
  const next: SaleNextStep = fiscal.state === "rejected" ? ifRejected : { kind: "new" };

  return { fiscal, delivery, paymentTerm, receipt, reused: input.reused, next, ifRejected, goodsLeftWith, notices };
}
