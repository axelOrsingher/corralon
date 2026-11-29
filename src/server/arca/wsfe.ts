import { toMoneyString } from "@/domain/money";

import { isArcaVoucherType } from "./codes";
import { fromArcaDate, toArcaDate } from "./dates";
import { arrayOf, escapeXml, pick, postSoap, soapEnvelope, textOf, type FetchLike, type XmlNode } from "./soap";
import type {
  ArcaMessage,
  AuthorizationRequest,
  AuthorizationResult,
  UnavailableReason,
  VoucherKey,
  VoucherLookup,
} from "./types";

/**
 * WSFEv1 (factura electrónica, mercado interno), SOAP 1.1. Spec: ARCA, "Manual para el
 * desarrollador WSFEv1" (RG 4291 and later; `CondicionIVAReceptorId` from RG 5616, issued in
 * 2024 and mandatory from 2025).
 */

export const WSFE_URLS = {
  homologation: "https://wswhomo.afip.gov.ar/wsfev1/service.asmx",
  production: "https://servicios1.afip.gov.ar/wsfev1/service.asmx",
} as const;

export const WSFE_NAMESPACE = "http://ar.gov.afip.dif.FEV1/";

/** Token or sign not valid (expired, from another environment...): renew the ticket. */
export const WSFE_TOKEN_ERROR_CODES: readonly number[] = [600];
/** The represented CUIT is not in the ticket: configuration (service not delegated). */
export const WSFE_AUTH_CONFIG_ERROR_CODES: readonly number[] = [601];
/** Internal errors of WSFE (application, database): try again later. */
export const WSFE_SERVICE_ERROR_CODES: readonly number[] = [500, 501, 502];
/** FECompConsultar: "no existen datos en nuestros registros". */
export const WSFE_NOT_FOUND_CODE = 602;

export interface WsfeAuth {
  token: string;
  sign: string;
  /** CUIT of the issuer (represented), 11 digits. */
  cuit: string;
}

function authXml(auth: WsfeAuth): string {
  return `<ar:Auth><ar:Token>${escapeXml(auth.token)}</ar:Token><ar:Sign>${escapeXml(auth.sign)}</ar:Sign><ar:Cuit>${escapeXml(auth.cuit)}</ar:Cuit></ar:Auth>`;
}

function envelope(operation: string, inner: string): string {
  return soapEnvelope(`<ar:${operation}>${inner}</ar:${operation}>`, { ar: WSFE_NAMESPACE });
}

function el(name: string, value: string | number): string {
  return `<ar:${name}>${escapeXml(value)}</ar:${name}>`;
}

export function buildLastAuthorizedEnvelope(auth: WsfeAuth, key: VoucherKey): string {
  return envelope(
    "FECompUltimoAutorizado",
    authXml(auth) + el("PtoVta", key.pointOfSale) + el("CbteTipo", key.voucherType),
  );
}

export function buildQueryVoucherEnvelope(auth: WsfeAuth, key: VoucherKey & { number: number }): string {
  return envelope(
    "FECompConsultar",
    authXml(auth) +
      `<ar:FeCompConsReq>${el("CbteTipo", key.voucherType)}${el("CbteNro", key.number)}${el("PtoVta", key.pointOfSale)}</ar:FeCompConsReq>`,
  );
}

export function buildDummyEnvelope(): string {
  return envelope("FEDummy", "");
}

/**
 * FECAESolicitar with a single voucher. Element order follows the WSDL sequence of
 * FECAEDetRequest (order matters for .asmx services).
 */
export function buildCaeRequestEnvelope(auth: WsfeAuth, request: AuthorizationRequest): string {
  const { amounts, customer } = request;
  const associated =
    request.associatedVouchers.length === 0
      ? ""
      : `<ar:CbtesAsoc>${request.associatedVouchers
          .map(
            (voucher) =>
              `<ar:CbteAsoc>${el("Tipo", voucher.voucherType)}${el("PtoVta", voucher.pointOfSale)}${el("Nro", voucher.number)}${el("Cuit", voucher.issuerCuit)}${el("CbteFch", toArcaDate(voucher.issueDate))}</ar:CbteAsoc>`,
          )
          .join("")}</ar:CbtesAsoc>`;
  const vat =
    request.vat.length === 0
      ? ""
      : `<ar:Iva>${request.vat
          .map(
            (line) =>
              `<ar:AlicIva>${el("Id", line.aliquotId)}${el("BaseImp", toMoneyString(line.base))}${el("Importe", toMoneyString(line.amount))}</ar:AlicIva>`,
          )
          .join("")}</ar:Iva>`;
  const detail =
    el("Concepto", request.concept) +
    el("DocTipo", customer.docType) +
    el("DocNro", customer.docNumber) +
    el("CbteDesde", request.number) +
    el("CbteHasta", request.number) +
    el("CbteFch", toArcaDate(request.issueDate)) +
    el("ImpTotal", toMoneyString(amounts.total)) +
    el("ImpTotConc", toMoneyString(amounts.nonTaxed)) +
    el("ImpNeto", toMoneyString(amounts.netTaxed)) +
    el("ImpOpEx", toMoneyString(amounts.exempt)) +
    el("ImpTrib", toMoneyString(amounts.otherTaxes)) +
    el("ImpIVA", toMoneyString(amounts.vat)) +
    el("MonId", "PES") +
    el("MonCotiz", "1") +
    el("CondicionIVAReceptorId", customer.vatConditionId) +
    associated +
    vat;
  return envelope(
    "FECAESolicitar",
    authXml(auth) +
      `<ar:FeCAEReq><ar:FeCabReq>${el("CantReg", 1)}${el("PtoVta", request.pointOfSale)}${el("CbteTipo", request.voucherType)}</ar:FeCabReq>` +
      `<ar:FeDetReq><ar:FECAEDetRequest>${detail}</ar:FECAEDetRequest></ar:FeDetReq></ar:FeCAEReq>`,
  );
}

// ---------------------------------------------------------------------------
// Parsing.
// ---------------------------------------------------------------------------

function messages(node: unknown, container: string, item: string): ArcaMessage[] {
  return arrayOf(node, container, item).map((entry) => ({
    code: Number(textOf(entry, "Code") ?? "0"),
    message: textOf(entry, "Msg") ?? "",
  }));
}

function describe(errors: ArcaMessage[]): string {
  return errors.map((error) => `${error.code}: ${error.message}`).join("; ");
}

/** What every WSFE answer can say before its own content. */
export type WsfeFailure =
  | { kind: "token_rejected"; detail: string }
  | { kind: "unavailable"; reason: UnavailableReason; detail: string };

function generalFailure(errors: ArcaMessage[]): WsfeFailure | null {
  if (errors.some((error) => WSFE_TOKEN_ERROR_CODES.includes(error.code))) {
    return { kind: "token_rejected", detail: describe(errors) };
  }
  if (errors.some((error) => WSFE_SERVICE_ERROR_CODES.includes(error.code))) {
    return { kind: "unavailable", reason: "service_error", detail: describe(errors) };
  }
  if (errors.some((error) => WSFE_AUTH_CONFIG_ERROR_CODES.includes(error.code))) {
    return { kind: "unavailable", reason: "wsfe_fault", detail: describe(errors) };
  }
  return null;
}

function resultNode(body: XmlNode, operation: string): unknown {
  return pick(body, `${operation}Response`, `${operation}Result`);
}

const INVALID: WsfeFailure = { kind: "unavailable", reason: "invalid_response", detail: "" };

function invalid(detail: string): WsfeFailure {
  return { ...INVALID, detail };
}

/**
 * `expectedNumber`: the number we asked for. An approval for any other number cannot be
 * matched to our document, so it is `unavailable/invalid_response` (the caller then queries
 * the number it asked for, contract (b)).
 */
export function parseCaeResponse(body: XmlNode, expectedNumber?: number): AuthorizationResult | WsfeFailure {
  const result = resultNode(body, "FECAESolicitar");
  if (result === undefined) return invalid("FECAESolicitarResponse without result");
  const errors = messages(result, "Errors", "Err");
  const failure = generalFailure(errors);
  if (failure) return failure;

  const detail = arrayOf(result, "FeDetResp", "FECAEDetResponse")[0];
  const observations = messages(detail, "Observaciones", "Obs");
  const outcome = textOf(detail, "Resultado") ?? textOf(result, "FeCabResp", "Resultado");

  if (outcome === "A") {
    const cae = textOf(detail, "CAE") ?? "";
    const caeDueDate = fromArcaDate(textOf(detail, "CAEFchVto") ?? "");
    const number = Number(textOf(detail, "CbteDesde"));
    if (!/^\d{14}$/.test(cae) || caeDueDate === null || !Number.isInteger(number)) {
      return invalid(`Approved without a valid CAE/CAEFchVto/CbteDesde (CAE "${cae}")`);
    }
    if (expectedNumber !== undefined && number !== expectedNumber) {
      return invalid(`Approved number ${number} instead of the requested ${expectedNumber} (CAE "${cae}")`);
    }
    return { status: "authorized", cae, caeDueDate, number, observations };
  }
  if (outcome === "R" || errors.length > 0) {
    // Detail rejections come in Observaciones; header ones in Errors.
    return { status: "rejected", errors: errors.length > 0 ? errors : observations, observations };
  }
  return invalid(`Unexpected Resultado "${outcome ?? ""}"`);
}

export function parseLastAuthorizedResponse(
  body: XmlNode,
): { kind: "ok"; number: number } | { kind: "errors"; errors: ArcaMessage[] } | WsfeFailure {
  const result = resultNode(body, "FECompUltimoAutorizado");
  if (result === undefined) return invalid("FECompUltimoAutorizadoResponse without result");
  const errors = messages(result, "Errors", "Err");
  const failure = generalFailure(errors);
  if (failure) return failure;
  if (errors.length > 0) return { kind: "errors", errors };
  const number = Number(textOf(result, "CbteNro"));
  if (!Number.isInteger(number) || number < 0) return invalid("CbteNro missing or not a number");
  return { kind: "ok", number };
}

export function parseQueryVoucherResponse(
  body: XmlNode,
): { kind: "ok"; voucher: VoucherLookup | null } | { kind: "errors"; errors: ArcaMessage[] } | WsfeFailure {
  const result = resultNode(body, "FECompConsultar");
  if (result === undefined) return invalid("FECompConsultarResponse without result");
  const errors = messages(result, "Errors", "Err");
  const failure = generalFailure(errors);
  if (failure) return failure;
  if (errors.some((error) => error.code === WSFE_NOT_FOUND_CODE)) return { kind: "ok", voucher: null };
  if (errors.length > 0) return { kind: "errors", errors };

  const get = pick(result, "ResultGet");
  const voucherType = Number(textOf(get, "CbteTipo"));
  const number = Number(textOf(get, "CbteDesde"));
  const pointOfSale = Number(textOf(get, "PtoVta"));
  const issueDate = fromArcaDate(textOf(get, "CbteFch") ?? "");
  const caeDueDate = fromArcaDate(textOf(get, "FchVto") ?? "");
  const cae = textOf(get, "CodAutorizacion") ?? "";
  // Number("") is 0, so check the text: a missing DocTipo must not pass as a valid one.
  const docTypeText = textOf(get, "DocTipo") ?? "";
  const customerDocType = /^\d+$/.test(docTypeText) ? Number(docTypeText) : Number.NaN;
  if (
    !isArcaVoucherType(voucherType) ||
    !Number.isInteger(customerDocType) ||
    !Number.isInteger(number) ||
    !Number.isInteger(pointOfSale) ||
    issueDate === null ||
    caeDueDate === null ||
    !/^\d{14}$/.test(cae)
  ) {
    return invalid("FECompConsultar ResultGet incomplete");
  }
  const amount = (name: string) => toMoneyString(textOf(get, name) ?? "0");
  return {
    kind: "ok",
    voucher: {
      voucherType,
      pointOfSale,
      number,
      issueDate,
      customerDocType,
      customerDocNumber: textOf(get, "DocNro") ?? "",
      total: amount("ImpTotal"),
      netTaxed: amount("ImpNeto"),
      vat: amount("ImpIVA"),
      cae,
      caeDueDate,
    },
  };
}

export interface ServiceStatus {
  appServer: string;
  dbServer: string;
  authServer: string;
}

export function parseDummyResponse(body: XmlNode): ServiceStatus | null {
  const result = resultNode(body, "FEDummy");
  if (result === undefined) return null;
  return {
    appServer: textOf(result, "AppServer") ?? "",
    dbServer: textOf(result, "DbServer") ?? "",
    authServer: textOf(result, "AuthServer") ?? "",
  };
}

// ---------------------------------------------------------------------------
// Calls.
// ---------------------------------------------------------------------------

export interface WsfeClientOptions {
  url: string;
  timeoutMs: number;
  fetch?: FetchLike;
}

/** Thin transport: one method per operation, answers already parsed. */
export class WsfeClient {
  constructor(private readonly options: WsfeClientOptions) {}

  private async call<T>(
    operation: string,
    envelopeXml: string,
    parse: (body: XmlNode) => T | WsfeFailure,
  ): Promise<T | WsfeFailure> {
    const response = await postSoap({
      url: this.options.url,
      soapAction: `${WSFE_NAMESPACE}${operation}`,
      envelope: envelopeXml,
      timeoutMs: this.options.timeoutMs,
      fetch: this.options.fetch,
    });
    if (response.kind === "unavailable") {
      return { kind: "unavailable", reason: response.reason, detail: response.detail };
    }
    if (response.kind === "fault") {
      return { kind: "unavailable", reason: "wsfe_fault", detail: `${response.code}: ${response.message}` };
    }
    try {
      return parse(response.body);
    } catch (error) {
      return invalid(error instanceof Error ? error.message : String(error));
    }
  }

  requestCae(auth: WsfeAuth, request: AuthorizationRequest) {
    return this.call("FECAESolicitar", buildCaeRequestEnvelope(auth, request), (body) =>
      parseCaeResponse(body, request.number),
    );
  }

  lastAuthorized(auth: WsfeAuth, key: VoucherKey) {
    return this.call(
      "FECompUltimoAutorizado",
      buildLastAuthorizedEnvelope(auth, key),
      parseLastAuthorizedResponse,
    );
  }

  queryVoucher(auth: WsfeAuth, key: VoucherKey & { number: number }) {
    return this.call("FECompConsultar", buildQueryVoucherEnvelope(auth, key), parseQueryVoucherResponse);
  }

  /** Health check; needs no ticket. */
  dummy() {
    return this.call("FEDummy", buildDummyEnvelope(), (body) => parseDummyResponse(body) ?? invalid("FEDummy without result"));
  }
}
