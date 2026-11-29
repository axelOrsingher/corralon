/**
 * Test helpers for the ARCA module: a self-signed certificate, recorded-style XML answers
 * of WSAA and WSFEv1 (written from the published service shapes, not captured from ARCA),
 * and a scriptable fetch stub. Not imported by app code.
 */
import { createPrivateKey, generateKeyPairSync } from "node:crypto";

import forge from "node-forge";

import { escapeXml } from "./soap";
import type { FetchLike } from "./soap";
import { formatArgentinaDateTime } from "./wsaa";

export const TEST_ISSUER_CUIT = "30712345671";

export interface TestCredentials {
  certificatePem: string;
  privateKeyPem: string;
}

export function createTestCredentials(
  options: { notAfter?: Date; notBefore?: Date; passphrase?: string } = {},
): TestCredentials {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: options.passphrase
      ? { type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase: options.passphrase }
      : { type: "pkcs8", format: "pem" },
  });
  const unencrypted = options.passphrase
    ? generateUnencrypted(privateKey, options.passphrase)
    : privateKey;
  const certificate = forge.pki.createCertificate();
  certificate.publicKey = forge.pki.publicKeyFromPem(publicKey);
  certificate.serialNumber = "0a1b2c3d";
  certificate.validity.notBefore = options.notBefore ?? new Date(Date.now() - 86_400_000);
  certificate.validity.notAfter = options.notAfter ?? new Date(Date.now() + 365 * 86_400_000);
  const attributes = [
    { name: "commonName", value: "corralon-test" },
    { name: "organizationName", value: "Corralon Test" },
    { type: "2.5.4.5", value: `CUIT ${TEST_ISSUER_CUIT}` },
  ];
  certificate.setSubject(attributes);
  certificate.setIssuer(attributes);
  certificate.sign(forge.pki.privateKeyFromPem(unencrypted), forge.md.sha256.create());
  return { certificatePem: forge.pki.certificateToPem(certificate), privateKeyPem: privateKey };
}

function generateUnencrypted(encryptedPem: string, passphrase: string): string {
  // Node can decrypt what it encrypted; forge needs the plain key to sign the certificate.
  return createPrivateKey({ key: encryptedPem, passphrase })
    .export({ type: "pkcs8", format: "pem" })
    .toString();
}

// ---------------------------------------------------------------------------
// Fetch stub.
// ---------------------------------------------------------------------------

export interface RecordedCall {
  url: string;
  soapAction: string;
  body: string;
}

export type StubAnswer =
  /** `delayMs`: answer after that long (to order concurrent calls). */
  | { status?: number; body: string; delayMs?: number }
  | { error: Error }
  /** Headers arrive (status 200), then the connection breaks while the body is read. */
  | { bodyError: Error }
  /** Never answers; resolves only when the request is aborted. */
  | { hang: true };

/** A fetch that answers from a script, per service, and records what was sent. */
export function createFetchStub(handler: (call: RecordedCall, index: number) => StubAnswer) {
  const calls: RecordedCall[] = [];
  const fetchStub: FetchLike = async (url, init) => {
    const headers = init.headers as Record<string, string>;
    const call = { url, soapAction: headers.SOAPAction ?? "", body: String(init.body) };
    calls.push(call);
    const answer = handler(call, calls.length - 1);
    if ("error" in answer) throw answer.error;
    if ("bodyError" in answer) {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("<?xml version="));
          controller.error(answer.bodyError);
        },
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "text/xml; charset=utf-8" } });
    }
    if ("body" in answer && answer.delayMs) {
      await new Promise((resolve) => setTimeout(resolve, answer.delayMs));
    }
    if ("hang" in answer) {
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        });
      });
    }
    return new Response(answer.body, {
      status: answer.status ?? 200,
      headers: { "Content-Type": "text/xml; charset=utf-8" },
    });
  };
  return { fetch: fetchStub, calls };
}

// ---------------------------------------------------------------------------
// WSAA answers.
// ---------------------------------------------------------------------------

export function wsaaLoginResponse(options: {
  token?: string;
  sign?: string;
  generatedAt: Date;
  expiresAt: Date;
}): string {
  const ticket =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<loginTicketResponse version="1.0">` +
    `<header><source>CN=wsaahomo, O=AFIP, C=AR, SERIALNUMBER=CUIT 33693450239</source>` +
    `<destination>SERIALNUMBER=CUIT ${TEST_ISSUER_CUIT}, CN=corralon-test</destination>` +
    `<uniqueId>1234567890</uniqueId>` +
    `<generationTime>${formatArgentinaDateTime(options.generatedAt)}</generationTime>` +
    `<expirationTime>${formatArgentinaDateTime(options.expiresAt)}</expirationTime></header>` +
    `<credentials><token>${options.token ?? "PD94bWwgdmVyc2lvbj0iMS4wIj8+VE9LRU4="}</token>` +
    `<sign>${options.sign ?? "U0lHTkFUVVJF"}</sign></credentials>` +
    `</loginTicketResponse>`;
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<soapenv:Body><loginCmsResponse xmlns="http://wsaa.view.sua.dvadac.desein.afip.gov">` +
    `<loginCmsReturn>${escapeXml(ticket)}</loginCmsReturn>` +
    `</loginCmsResponse></soapenv:Body></soapenv:Envelope>`
  );
}

export function wsaaFault(code: string, message: string): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<soapenv:Body><soapenv:Fault>` +
    `<faultcode xmlns:ns1="http://xml.apache.org/axis/">ns1:${code}</faultcode>` +
    `<faultstring>${escapeXml(message)}</faultstring>` +
    `<detail><ns2:hostname xmlns:ns2="http://xml.apache.org/axis/">wsaahomo</ns2:hostname></detail>` +
    `</soapenv:Fault></soapenv:Body></soapenv:Envelope>`
  );
}

export const WSAA_ALREADY_AUTHENTICATED_FAULT = wsaaFault(
  "coe.alreadyAuthenticated",
  "El CEE ya posee un TA valido para el acceso al WSN solicitado",
);

// ---------------------------------------------------------------------------
// WSFEv1 answers.
// ---------------------------------------------------------------------------

function wsfeEnvelope(inner: string): string {
  return (
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">` +
    `<soap:Body>${inner}</soap:Body></soap:Envelope>`
  );
}

interface Msg {
  code: number;
  message: string;
}

function errorsXml(errors: Msg[] = []): string {
  if (errors.length === 0) return "";
  return `<Errors>${errors.map((e) => `<Err><Code>${e.code}</Code><Msg>${escapeXml(e.message)}</Msg></Err>`).join("")}</Errors>`;
}

function observationsXml(observations: Msg[] = []): string {
  if (observations.length === 0) return "";
  return `<Observaciones>${observations.map((o) => `<Obs><Code>${o.code}</Code><Msg>${escapeXml(o.message)}</Msg></Obs>`).join("")}</Observaciones>`;
}

export function wsfeCaeResponse(options: {
  result: "A" | "R";
  pointOfSale: number;
  voucherType: number;
  number: number;
  issueDate: string;
  docType?: number;
  docNumber?: string;
  cae?: string;
  caeDueDate?: string;
  observations?: Msg[];
  errors?: Msg[];
  withDetail?: boolean;
}): string {
  const detail =
    options.withDetail === false
      ? ""
      : `<FeDetResp><FECAEDetResponse>` +
        `<Concepto>1</Concepto><DocTipo>${options.docType ?? 80}</DocTipo><DocNro>${options.docNumber ?? "20123456786"}</DocNro>` +
        `<CbteDesde>${options.number}</CbteDesde><CbteHasta>${options.number}</CbteHasta>` +
        `<CbteFch>${options.issueDate}</CbteFch><Resultado>${options.result}</Resultado>` +
        observationsXml(options.observations) +
        `<CAE>${options.result === "A" ? (options.cae ?? "") : ""}</CAE>` +
        `<CAEFchVto>${options.result === "A" ? (options.caeDueDate ?? "") : ""}</CAEFchVto>` +
        `</FECAEDetResponse></FeDetResp>`;
  return wsfeEnvelope(
    `<FECAESolicitarResponse xmlns="http://ar.gov.afip.dif.FEV1/"><FECAESolicitarResult>` +
      `<FeCabResp><Cuit>${TEST_ISSUER_CUIT}</Cuit><PtoVta>${options.pointOfSale}</PtoVta><CbteTipo>${options.voucherType}</CbteTipo>` +
      `<FchProceso>20261129103000</FchProceso><CantReg>1</CantReg><Resultado>${options.result}</Resultado><Reproceso>N</Reproceso></FeCabResp>` +
      detail +
      errorsXml(options.errors) +
      `</FECAESolicitarResult></FECAESolicitarResponse>`,
  );
}

export function wsfeLastAuthorizedResponse(options: {
  pointOfSale: number;
  voucherType: number;
  number: number;
  errors?: Msg[];
}): string {
  return wsfeEnvelope(
    `<FECompUltimoAutorizadoResponse xmlns="http://ar.gov.afip.dif.FEV1/"><FECompUltimoAutorizadoResult>` +
      `<PtoVta>${options.pointOfSale}</PtoVta><CbteTipo>${options.voucherType}</CbteTipo><CbteNro>${options.number}</CbteNro>` +
      errorsXml(options.errors) +
      `</FECompUltimoAutorizadoResult></FECompUltimoAutorizadoResponse>`,
  );
}

export function wsfeQueryVoucherResponse(
  options:
    | {
        found: true;
        pointOfSale: number;
        voucherType: number;
        number: number;
        issueDate: string;
        total: string;
        net: string;
        vat: string;
        cae: string;
        caeDueDate: string;
        /** Raw `DocTipo` text; default "80". */
        docType?: string;
      }
    | { found: false },
): string {
  const inner = options.found
    ? `<ResultGet><Concepto>1</Concepto><DocTipo>${options.docType ?? "80"}</DocTipo><DocNro>20123456786</DocNro>` +
      `<CbteDesde>${options.number}</CbteDesde><CbteHasta>${options.number}</CbteHasta><CbteFch>${options.issueDate}</CbteFch>` +
      `<ImpTotal>${options.total}</ImpTotal><ImpTotConc>0</ImpTotConc><ImpNeto>${options.net}</ImpNeto><ImpOpEx>0</ImpOpEx><ImpTrib>0</ImpTrib><ImpIVA>${options.vat}</ImpIVA>` +
      `<FchServDesde/><FchServHasta/><FchVtoPago/><MonId>PES</MonId><MonCotiz>1</MonCotiz>` +
      `<Iva><AlicIva><Id>5</Id><BaseImp>${options.net}</BaseImp><Importe>${options.vat}</Importe></AlicIva></Iva>` +
      `<Resultado>A</Resultado><CodAutorizacion>${options.cae}</CodAutorizacion><EmisionTipo>CAE</EmisionTipo>` +
      `<FchVto>${options.caeDueDate}</FchVto><FchProceso>20261129103000</FchProceso>` +
      `<PtoVta>${options.pointOfSale}</PtoVta><CbteTipo>${options.voucherType}</CbteTipo></ResultGet>`
    : errorsXml([
        { code: 602, message: "Sin Resultados: - No existen datos en nuestros registros para los parametros ingresados." },
      ]);
  return wsfeEnvelope(
    `<FECompConsultarResponse xmlns="http://ar.gov.afip.dif.FEV1/"><FECompConsultarResult>${inner}</FECompConsultarResult></FECompConsultarResponse>`,
  );
}

export function wsfeDummyResponse(): string {
  return wsfeEnvelope(
    `<FEDummyResponse xmlns="http://ar.gov.afip.dif.FEV1/"><FEDummyResult><AppServer>OK</AppServer><DbServer>OK</DbServer><AuthServer>OK</AuthServer></FEDummyResult></FEDummyResponse>`,
  );
}

export function wsfeTokenError(operation: "FECAESolicitar" | "FECompUltimoAutorizado"): string {
  return wsfeEnvelope(
    `<${operation}Response xmlns="http://ar.gov.afip.dif.FEV1/"><${operation}Result>` +
      errorsXml([{ code: 600, message: "ValidacionDeToken: No validaron las fechas del token GenTime, ExpTime, NowUTC" }]) +
      `</${operation}Result></${operation}Response>`,
  );
}
