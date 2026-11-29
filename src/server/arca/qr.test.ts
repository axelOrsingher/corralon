import { describe, expect, it } from "vitest";

import { ARCA_QR_BASE_URL, buildArcaQrPayload, buildArcaQrUrl, encodeArcaQrUrl } from "./qr";
import { TEST_ISSUER_CUIT } from "./test-support";

function decode(url: string): unknown {
  const parsed = new URL(url);
  expect(`${parsed.origin}${parsed.pathname}`).toBe(ARCA_QR_BASE_URL);
  const p = url.slice(url.indexOf("?p=") + 3);
  return JSON.parse(Buffer.from(p, "base64").toString("utf8"));
}

describe("buildArcaQrUrl", () => {
  it("encodes the official example of the specification byte for byte", () => {
    // Example of ARCA's "Especificaciones técnicas del código QR" (dollar invoice, ctz 65).
    const official =
      "https://www.afip.gob.ar/fe/qr/?p=eyJ2ZXIiOjEsImZlY2hhIjoiMjAyMC0xMC0xMyIsImN1aXQiOjMwMDAwMDAwMDA3LCJwdG9WdGEiOjEwLCJ0aXBvQ21wIjoxLCJucm9DbXAiOjk0LCJpbXBvcnRlIjoxMjEwMCwibW9uZWRhIjoiRE9MIiwiY3R6Ijo2NSwidGlwb0RvY1JlYyI6ODAsIm5yb0RvY1JlYyI6MjAwMDAwMDAwMDEsInRpcG9Db2RBdXQiOiJFIiwiY29kQXV0Ijo3MDQxNzA1NDM2NzQ3Nn0=";
    const ours = buildArcaQrPayload({
      issueDate: "2020-10-13",
      issuerCuit: "30000000007",
      pointOfSale: 10,
      voucherType: 1,
      number: 94,
      total: "12100.00",
      customerDocType: 80,
      customerDocNumber: "20000000001",
      cae: "70417054367476",
    });
    // Same JSON except currency and rate, which we always send as pesos.
    expect(encodeArcaQrUrl(ours.replace('"moneda":"PES","ctz":1', '"moneda":"DOL","ctz":65'))).toBe(official);
  });

  it("decodes to the voucher's JSON with exact amounts", () => {
    const url = buildArcaQrUrl({
      issueDate: "2026-11-29",
      issuerCuit: "30-71234567-1",
      pointOfSale: 3,
      voucherType: 6,
      number: 1234,
      total: "106397.84",
      customerDocType: 99,
      customerDocNumber: "0",
      cae: "74123456789012",
    });
    expect(decode(url)).toEqual({
      ver: 1,
      fecha: "2026-11-29",
      cuit: Number(TEST_ISSUER_CUIT),
      ptoVta: 3,
      tipoCmp: 6,
      nroCmp: 1234,
      importe: 106397.84,
      moneda: "PES",
      ctz: 1,
      tipoDocRec: 99,
      nroDocRec: 0,
      tipoCodAut: "E",
      codAut: 74123456789012,
    });
    expect(Buffer.from(url.split("?p=")[1]!, "base64").toString()).toContain('"importe":106397.84,');
  });

  it("rejects malformed data", () => {
    const base = {
      issueDate: "2026-11-29",
      issuerCuit: TEST_ISSUER_CUIT,
      pointOfSale: 3,
      voucherType: 1,
      number: 1,
      total: "121.00",
      customerDocType: 80,
      customerDocNumber: "20123456786",
      cae: "74123456789012",
    } as const;
    expect(() => buildArcaQrUrl({ ...base, cae: "123" })).toThrow(/cae/);
    expect(() => buildArcaQrUrl({ ...base, issuerCuit: "3071234567" })).toThrow(/CUIT/);
    expect(() => buildArcaQrUrl({ ...base, issueDate: "29/11/2026" })).toThrow(/issueDate/);
    expect(() => buildArcaQrUrl({ ...base, total: "1.234,50" })).toThrow();
  });
});
