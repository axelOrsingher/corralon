import type { CustomerDocType, FiscalDocumentType, InvoiceLetter, VatCondition, VatRate } from "@/domain/types";

import {
  ARCA_DOC_TYPES,
  ARCA_RECEPTOR_VAT_CONDITIONS,
  ARCA_VAT_ALIQUOTS,
  ARCA_VOUCHER_TYPES,
  type ArcaDocType,
  type ArcaReceptorVatCondition,
  type ArcaVatAliquotId,
  type ArcaVoucherType,
} from "./types";

/** Mapping between our enums and ARCA's codes (documented in docs/ARCA.md). */

export function arcaVoucherType(kind: FiscalDocumentType, letter: InvoiceLetter): ArcaVoucherType {
  return ARCA_VOUCHER_TYPES[`${kind}_${letter}`];
}

const VOUCHER_TYPE_INFO: Record<ArcaVoucherType, { kind: FiscalDocumentType; letter: InvoiceLetter }> = {
  1: { kind: "invoice", letter: "A" },
  2: { kind: "debit_note", letter: "A" },
  3: { kind: "credit_note", letter: "A" },
  6: { kind: "invoice", letter: "B" },
  7: { kind: "debit_note", letter: "B" },
  8: { kind: "credit_note", letter: "B" },
};

export function isArcaVoucherType(value: number): value is ArcaVoucherType {
  return Object.prototype.hasOwnProperty.call(VOUCHER_TYPE_INFO, value);
}

/** Kind and letter of an ARCA voucher type we issue. */
export function voucherTypeInfo(type: ArcaVoucherType): {
  kind: FiscalDocumentType;
  letter: InvoiceLetter;
} {
  return VOUCHER_TYPE_INFO[type];
}

export function arcaDocType(docType: CustomerDocType | null): ArcaDocType {
  return docType === null ? ARCA_DOC_TYPES.none : ARCA_DOC_TYPES[docType];
}

export function arcaReceptorVatCondition(vatCondition: VatCondition): ArcaReceptorVatCondition {
  return ARCA_RECEPTOR_VAT_CONDITIONS[vatCondition];
}

export function arcaVatAliquotId(rate: VatRate): ArcaVatAliquotId {
  return ARCA_VAT_ALIQUOTS[rate];
}

/** Rate in percent of an aliquot id: 3 -> "0", 4 -> "10.5", 5 -> "21", 6 -> "27". */
export function vatRateOfAliquot(id: ArcaVatAliquotId): VatRate {
  const entry = Object.entries(ARCA_VAT_ALIQUOTS).find(([, value]) => value === id);
  if (!entry) throw new Error(`Unknown ARCA VAT aliquot id ${String(id)}`);
  return entry[0] as VatRate;
}

/**
 * Receptor VAT conditions ARCA accepts for each voucher class, among the ones we map to
 * (FEParamGetCondicionIvaReceptor). Monotributo appears in both: A since RG 5003/2021,
 * B still accepted (DECISIONES 19 keeps the B option configurable).
 */
export const RECEPTOR_CONDITIONS_BY_CLASS: Record<InvoiceLetter, readonly ArcaReceptorVatCondition[]> = {
  A: [1, 6],
  B: [4, 5, 6],
};
