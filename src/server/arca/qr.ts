import { toDecimal } from "@/domain/money";
import { normalizeCuit } from "@/domain/tax-id";

import { isIsoDate } from "./dates";
import type { ArcaVoucherType } from "./types";

/**
 * QR of an electronic voucher (RG 4892/2020, "Especificaciones técnicas del código QR"):
 * https://www.afip.gob.ar/fe/qr/?p=<base64 of a JSON>. ARCA kept the afip.gob.ar URL.
 */
export const ARCA_QR_BASE_URL = "https://www.afip.gob.ar/fe/qr/";

export interface ArcaQrInput {
  /** "YYYY-MM-DD". */
  issueDate: string;
  /** Issuer CUIT (ours). */
  issuerCuit: string;
  pointOfSale: number;
  voucherType: ArcaVoucherType;
  number: number;
  /** Voucher total, decimal string. */
  total: string;
  /** ARCA doc type of the customer (80, 96, 99). */
  customerDocType: number;
  /** Digits; "0" for doc type 99. */
  customerDocNumber: string;
  /** 14-digit CAE. */
  cae: string;
}

function assertDigits(value: string, name: string, length?: number): string {
  const text = value.trim();
  if (!/^\d+$/.test(text) || (length !== undefined && text.length !== length)) {
    throw new Error(`${name} must be ${length ?? "only"} digits, got "${value}"`);
  }
  // Without leading zeros: they go into the JSON as numbers.
  return text.replace(/^0+(?=\d)/, "");
}

function assertPositiveInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer, got ${String(value)}`);
  }
  return value;
}

/**
 * The JSON of the QR, with the field order of ARCA's specification. Built by hand so the
 * amounts go in as JSON numbers without passing through a JS float (12100.5, not 12100.499..).
 */
export function buildArcaQrPayload(input: ArcaQrInput): string {
  if (!isIsoDate(input.issueDate)) throw new Error(`Invalid issueDate "${input.issueDate}"`);
  // 11 digits is enough here: the company CUIT was validated when it was loaded, and the
  // specification's own example uses a placeholder (30000000007) without a real check digit.
  const cuit = normalizeCuit(input.issuerCuit);
  if (cuit === null) throw new Error(`Invalid issuer CUIT "${input.issuerCuit}"`);
  const total = toDecimal(input.total);
  if (total.isNegative()) throw new Error(`Invalid total "${input.total}"`);

  const fields: [string, string][] = [
    ["ver", "1"],
    ["fecha", JSON.stringify(input.issueDate)],
    ["cuit", cuit],
    ["ptoVta", String(assertPositiveInteger(input.pointOfSale, "pointOfSale"))],
    ["tipoCmp", String(assertPositiveInteger(input.voucherType, "voucherType"))],
    ["nroCmp", String(assertPositiveInteger(input.number, "number"))],
    // decimal.js prints the shortest exact form: "12100", "12100.5".
    ["importe", total.toFixed()],
    ["moneda", JSON.stringify("PES")],
    ["ctz", "1"],
    ["tipoDocRec", String(assertPositiveInteger(input.customerDocType, "customerDocType"))],
    ["nroDocRec", assertDigits(input.customerDocNumber, "customerDocNumber")],
    ["tipoCodAut", JSON.stringify("E")],
    ["codAut", assertDigits(input.cae, "cae", 14)],
  ];
  return `{${fields.map(([key, value]) => `"${key}":${value}`).join(",")}}`;
}

export function encodeArcaQrUrl(payloadJson: string): string {
  return `${ARCA_QR_BASE_URL}?p=${Buffer.from(payloadJson, "utf8").toString("base64")}`;
}

/** The URL to encode in the voucher's QR (T15 renders it). */
export function buildArcaQrUrl(input: ArcaQrInput): string {
  return encodeArcaQrUrl(buildArcaQrPayload(input));
}
