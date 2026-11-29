import { describe, expect, it } from "vitest";

import { calculateDocumentTotals } from "@/domain/totals";

import { buildAuthorizationRequest } from "./request";
import { parseXml, pick } from "./soap";
import {
  TEST_ISSUER_CUIT,
  wsfeCaeResponse,
  wsfeDummyResponse,
  wsfeLastAuthorizedResponse,
  wsfeQueryVoucherResponse,
  wsfeTokenError,
} from "./test-support";
import {
  buildCaeRequestEnvelope,
  buildLastAuthorizedEnvelope,
  buildQueryVoucherEnvelope,
  parseCaeResponse,
  parseDummyResponse,
  parseLastAuthorizedResponse,
  parseQueryVoucherResponse,
} from "./wsfe";

const AUTH = { token: "tok<en>&", sign: "si'g\"n", cuit: TEST_ISSUER_CUIT };

function body(xml: string) {
  return pick(parseXml(xml), "Envelope", "Body") as Record<string, unknown>;
}

const creditNote = buildAuthorizationRequest({
  kind: "credit_note",
  letter: "A",
  pointOfSale: 3,
  number: 8,
  issueDate: "2026-11-29",
  customer: { vatCondition: "vat_registered", docType: "cuit", docNumber: "20123456786" },
  totals: calculateDocumentTotals([
    { quantity: "1", unitPrice: "1000.00", vatRate: "21" },
    { quantity: "2", unitPrice: "50.25", vatRate: "10.5" },
  ]),
  associatedVoucher: {
    kind: "invoice",
    letter: "A",
    pointOfSale: 3,
    number: 125,
    issueDate: "2026-11-20",
    issuerCuit: TEST_ISSUER_CUIT,
  },
});

describe("request envelopes", () => {
  it("escapes the credentials", () => {
    const xml = buildLastAuthorizedEnvelope(AUTH, { pointOfSale: 3, voucherType: 1 });
    expect(xml).toContain("<ar:Token>tok&lt;en&gt;&amp;</ar:Token><ar:Sign>si&apos;g&quot;n</ar:Sign>");
    expect(xml).toContain("<ar:PtoVta>3</ar:PtoVta><ar:CbteTipo>1</ar:CbteTipo>");
    expect(xml).toContain('xmlns:ar="http://ar.gov.afip.dif.FEV1/"');
    // Well formed.
    expect(() => parseXml(xml)).not.toThrow();
  });

  it("builds FECAESolicitar with the WSDL element order", () => {
    const xml = buildCaeRequestEnvelope(AUTH, creditNote);
    expect(() => parseXml(xml)).not.toThrow();
    expect(xml).toContain(
      "<ar:FeCabReq><ar:CantReg>1</ar:CantReg><ar:PtoVta>3</ar:PtoVta><ar:CbteTipo>3</ar:CbteTipo></ar:FeCabReq>",
    );
    const detail = xml.slice(xml.indexOf("<ar:FECAEDetRequest>"), xml.indexOf("</ar:FECAEDetRequest>"));
    const order = [...detail.matchAll(/<ar:(\w+)>/g)].map((match) => match[1]);
    expect(order).toEqual([
      "FECAEDetRequest",
      "Concepto",
      "DocTipo",
      "DocNro",
      "CbteDesde",
      "CbteHasta",
      "CbteFch",
      "ImpTotal",
      "ImpTotConc",
      "ImpNeto",
      "ImpOpEx",
      "ImpTrib",
      "ImpIVA",
      "MonId",
      "MonCotiz",
      "CondicionIVAReceptorId",
      "CbtesAsoc",
      "CbteAsoc",
      "Tipo",
      "PtoVta",
      "Nro",
      "Cuit",
      "CbteFch",
      "Iva",
      "AlicIva",
      "Id",
      "BaseImp",
      "Importe",
      "AlicIva",
      "Id",
      "BaseImp",
      "Importe",
    ]);
    expect(detail).toContain("<ar:DocTipo>80</ar:DocTipo><ar:DocNro>20123456786</ar:DocNro>");
    expect(detail).toContain("<ar:CbteDesde>8</ar:CbteDesde><ar:CbteHasta>8</ar:CbteHasta><ar:CbteFch>20261129</ar:CbteFch>");
    expect(detail).toContain("<ar:ImpTotal>1321.05</ar:ImpTotal><ar:ImpTotConc>0.00</ar:ImpTotConc><ar:ImpNeto>1100.50</ar:ImpNeto>");
    expect(detail).toContain("<ar:ImpIVA>220.55</ar:ImpIVA><ar:MonId>PES</ar:MonId><ar:MonCotiz>1</ar:MonCotiz>");
    expect(detail).toContain("<ar:CondicionIVAReceptorId>1</ar:CondicionIVAReceptorId>");
    expect(detail).toContain(
      `<ar:CbteAsoc><ar:Tipo>1</ar:Tipo><ar:PtoVta>3</ar:PtoVta><ar:Nro>125</ar:Nro><ar:Cuit>${TEST_ISSUER_CUIT}</ar:Cuit><ar:CbteFch>20261120</ar:CbteFch></ar:CbteAsoc>`,
    );
    expect(detail).toContain(
      "<ar:AlicIva><ar:Id>4</ar:Id><ar:BaseImp>100.50</ar:BaseImp><ar:Importe>10.55</ar:Importe></ar:AlicIva>" +
        "<ar:AlicIva><ar:Id>5</ar:Id><ar:BaseImp>1000.00</ar:BaseImp><ar:Importe>210.00</ar:Importe></ar:AlicIva>",
    );
  });

  it("builds FECompConsultar", () => {
    expect(buildQueryVoucherEnvelope(AUTH, { pointOfSale: 3, voucherType: 6, number: 77 })).toContain(
      "<ar:FeCompConsReq><ar:CbteTipo>6</ar:CbteTipo><ar:CbteNro>77</ar:CbteNro><ar:PtoVta>3</ar:PtoVta></ar:FeCompConsReq>",
    );
  });
});

describe("FECAESolicitar answers", () => {
  const base = { pointOfSale: 3, voucherType: 1, number: 126, issueDate: "20261129" };

  it("approved with CAE", () => {
    const result = parseCaeResponse(
      body(wsfeCaeResponse({ ...base, result: "A", cae: "76482915736284", caeDueDate: "20261209" })),
    );
    expect(result).toEqual({
      status: "authorized",
      cae: "76482915736284",
      caeDueDate: "2026-12-09",
      number: 126,
      observations: [],
    });
  });

  it("approved with observations", () => {
    const result = parseCaeResponse(
      body(
        wsfeCaeResponse({
          ...base,
          result: "A",
          cae: "76482915736284",
          caeDueDate: "20261209",
          observations: [{ code: 10217, message: "Observación informativa" }],
        }),
      ),
    );
    expect(result).toMatchObject({ status: "authorized", observations: [{ code: 10217, message: "Observación informativa" }] });
  });

  it("rejected in the detail (Observaciones) and in the header (Errors)", () => {
    const detail = parseCaeResponse(
      body(
        wsfeCaeResponse({
          ...base,
          result: "R",
          observations: [
            { code: 10016, message: "El numero o fecha del comprobante no se corresponde con el proximo a autorizar." },
            { code: 10242, message: "Condicion IVA receptor invalida" },
          ],
        }),
      ),
    );
    expect(detail).toEqual({
      status: "rejected",
      errors: [
        { code: 10016, message: "El numero o fecha del comprobante no se corresponde con el proximo a autorizar." },
        { code: 10242, message: "Condicion IVA receptor invalida" },
      ],
      observations: [
        { code: 10016, message: "El numero o fecha del comprobante no se corresponde con el proximo a autorizar." },
        { code: 10242, message: "Condicion IVA receptor invalida" },
      ],
    });
    const header = parseCaeResponse(
      body(
        wsfeCaeResponse({
          ...base,
          result: "R",
          withDetail: false,
          errors: [{ code: 10000, message: "Punto de venta no habilitado" }],
        }),
      ),
    );
    expect(header).toEqual({
      status: "rejected",
      errors: [{ code: 10000, message: "Punto de venta no habilitado" }],
      observations: [],
    });
  });

  it("token and internal errors are not rejections", () => {
    expect(parseCaeResponse(body(wsfeTokenError("FECAESolicitar")))).toMatchObject({ kind: "token_rejected" });
    expect(
      parseCaeResponse(
        body(wsfeCaeResponse({ ...base, result: "R", withDetail: false, errors: [{ code: 501, message: "Error interno de base de datos" }] })),
      ),
    ).toMatchObject({ kind: "unavailable", reason: "service_error" });
  });

  it("an approval for a number other than the requested one is not trusted", () => {
    const approved = body(wsfeCaeResponse({ ...base, result: "A", cae: "76482915736284", caeDueDate: "20261209" }));
    expect(parseCaeResponse(approved, 126)).toMatchObject({ status: "authorized", number: 126 });
    expect(parseCaeResponse(approved, 125)).toMatchObject({
      kind: "unavailable",
      reason: "invalid_response",
      detail: expect.stringContaining("instead of the requested 125") as unknown,
    });
  });

  it("an approval without a valid CAE is not trusted", () => {
    expect(parseCaeResponse(body(wsfeCaeResponse({ ...base, result: "A", cae: "", caeDueDate: "" })))).toMatchObject({
      kind: "unavailable",
      reason: "invalid_response",
    });
  });
});

describe("other answers", () => {
  it("FECompUltimoAutorizado", () => {
    expect(parseLastAuthorizedResponse(body(wsfeLastAuthorizedResponse({ pointOfSale: 3, voucherType: 6, number: 1532 })))).toEqual({
      kind: "ok",
      number: 1532,
    });
    expect(
      parseLastAuthorizedResponse(
        body(
          wsfeLastAuthorizedResponse({
            pointOfSale: 9,
            voucherType: 6,
            number: 0,
            errors: [{ code: 11002, message: "El punto de venta no se encuentra habilitado" }],
          }),
        ),
      ),
    ).toEqual({ kind: "errors", errors: [{ code: 11002, message: "El punto de venta no se encuentra habilitado" }] });
  });

  it("FECompConsultar found and not found", () => {
    expect(
      parseQueryVoucherResponse(
        body(
          wsfeQueryVoucherResponse({
            found: true,
            pointOfSale: 3,
            voucherType: 1,
            number: 126,
            issueDate: "20261129",
            total: "121",
            net: "100",
            vat: "21",
            cae: "76482915736284",
            caeDueDate: "20261209",
          }),
        ),
      ),
    ).toEqual({
      kind: "ok",
      voucher: {
        voucherType: 1,
        pointOfSale: 3,
        number: 126,
        issueDate: "2026-11-29",
        customerDocType: 80,
        customerDocNumber: "20123456786",
        total: "121.00",
        netTaxed: "100.00",
        vat: "21.00",
        cae: "76482915736284",
        caeDueDate: "2026-12-09",
      },
    });
    expect(parseQueryVoucherResponse(body(wsfeQueryVoucherResponse({ found: false })))).toEqual({ kind: "ok", voucher: null });
  });

  it("FECompConsultar with a missing or non-numeric DocTipo is invalid, not NaN", () => {
    const found = {
      found: true,
      pointOfSale: 3,
      voucherType: 1,
      number: 126,
      issueDate: "20261129",
      total: "121",
      net: "100",
      vat: "21",
      cae: "76482915736284",
      caeDueDate: "20261209",
    } as const;
    for (const docType of ["", "CUIT", "80.5"]) {
      expect(parseQueryVoucherResponse(body(wsfeQueryVoucherResponse({ ...found, docType })))).toMatchObject({
        kind: "unavailable",
        reason: "invalid_response",
      });
    }
  });

  it("FEDummy", () => {
    expect(parseDummyResponse(body(wsfeDummyResponse()))).toEqual({ appServer: "OK", dbServer: "OK", authServer: "OK" });
  });
});
