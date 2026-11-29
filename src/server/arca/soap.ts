import { XMLParser } from "fast-xml-parser";

import type { UnavailableReason } from "./types";

/** Minimal SOAP 1.1 over fetch for WSAA and WSFE: no SOAP framework, no WSDL. */

export function escapeXml(value: string | number): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Repeated elements we read as arrays even when there is only one. */
const ARRAY_ELEMENTS = new Set(["Err", "Obs", "Evt", "AlicIva", "FECAEDetResponse", "CbteAsoc"]);

const parser = new XMLParser({
  removeNSPrefix: true,
  ignoreAttributes: true,
  // Everything stays a string: amounts, CUITs and CAEs must not become JS numbers.
  parseTagValue: false,
  trimValues: true,
  isArray: (name) => ARRAY_ELEMENTS.has(name),
  // loginCmsReturn carries the whole ticket XML escaped: a few hundred &lt;/&gt;.
  processEntities: {
    enabled: true,
    maxTotalExpansions: 100_000,
    maxExpandedLength: 2_000_000,
  },
  htmlEntities: false,
});

export type XmlNode = Record<string, unknown>;

/** Parses XML; throws on malformed input. */
export function parseXml(xml: string): XmlNode {
  const parsed: unknown = parser.parse(xml, true);
  if (typeof parsed !== "object" || parsed === null) throw new Error("Empty XML document");
  return parsed as XmlNode;
}

/** Follows a path of element names; undefined when any step is missing. */
export function pick(node: unknown, ...path: string[]): unknown {
  let current: unknown = node;
  for (const name of path) {
    if (typeof current !== "object" || current === null || Array.isArray(current)) return undefined;
    current = (current as XmlNode)[name];
  }
  return current;
}

/** Text content of an element ("" for an empty one), or undefined when missing. */
export function textOf(node: unknown, ...path: string[]): string | undefined {
  const value = pick(node, ...path);
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === "" || (typeof value === "object" && value !== null && Object.keys(value).length === 0)) {
    return "";
  }
  return undefined;
}

export function arrayOf(node: unknown, ...path: string[]): unknown[] {
  const value = pick(node, ...path);
  if (value === undefined || value === null || value === "") return [];
  return Array.isArray(value) ? value : [value];
}

export function soapEnvelope(body: string, namespaces: Record<string, string>): string {
  const ns = Object.entries(namespaces)
    .map(([prefix, uri]) => ` xmlns:${prefix}="${escapeXml(uri)}"`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"${ns}><soapenv:Header/><soapenv:Body>${body}</soapenv:Body></soapenv:Envelope>`;
}

export type SoapResponse =
  | { kind: "body"; body: XmlNode }
  | { kind: "fault"; code: string; message: string; httpStatus: number }
  | { kind: "unavailable"; reason: UnavailableReason; detail: string };

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface SoapCall {
  url: string;
  soapAction: string;
  envelope: string;
  timeoutMs: number;
  fetch?: FetchLike;
}

/**
 * POSTs a SOAP envelope. Never throws: network errors, timeouts and HTTP errors without a SOAP
 * fault come back as "unavailable"; a SOAP fault (WSAA answers them with HTTP 500) as "fault".
 *
 * Transport failures are told apart by WHEN they happen:
 * - before any response (`timeout`, `network`): ARCA may or may not have received the
 *   request (a reset right after sending the body looks the same as "never sent");
 * - after the response headers arrived (`response_interrupted`): ARCA got the request and
 *   was answering, so an authorization most likely happened.
 * Both are `unavailable` and both oblige the caller to `queryVoucher` before re-sending or
 * voiding; the distinction is for logs and for the admin, not a license to skip the query.
 */
export async function postSoap(call: SoapCall): Promise<SoapResponse> {
  const doFetch = call.fetch ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), call.timeoutMs);
  const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error));
  let status: number;
  let text: string;
  try {
    let response: Response;
    try {
      response = await doFetch(call.url, {
        method: "POST",
        headers: {
          "Content-Type": "text/xml; charset=utf-8",
          SOAPAction: `"${call.soapAction}"`,
        },
        body: call.envelope,
        signal: controller.signal,
      });
    } catch (error) {
      return controller.signal.aborted
        ? { kind: "unavailable", reason: "timeout", detail: `No answer in ${call.timeoutMs} ms` }
        : { kind: "unavailable", reason: "network", detail: describeError(error) };
    }
    status = response.status;
    try {
      text = await response.text();
    } catch (error) {
      return {
        kind: "unavailable",
        reason: "response_interrupted",
        detail: controller.signal.aborted
          ? `HTTP ${status}: body not received in ${call.timeoutMs} ms`
          : `HTTP ${status}: connection lost while reading the body (${describeError(error)})`,
      };
    }
  } finally {
    clearTimeout(timer);
  }

  let body: unknown;
  try {
    body = pick(parseXml(text), "Envelope", "Body");
  } catch {
    body = undefined;
  }
  const fault = pick(body, "Fault");
  if (fault !== undefined) {
    const code = (textOf(fault, "faultcode") ?? "").split(":").pop() ?? "";
    return { kind: "fault", code, message: textOf(fault, "faultstring") ?? "", httpStatus: status };
  }
  if (status < 200 || status >= 300) {
    return { kind: "unavailable", reason: "http_error", detail: `HTTP ${status}` };
  }
  if (typeof body !== "object" || body === null) {
    return { kind: "unavailable", reason: "invalid_response", detail: "Not a SOAP envelope" };
  }
  return { kind: "body", body: body as XmlNode };
}
