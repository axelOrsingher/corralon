import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { calculateDocumentTotals } from "@/domain/totals";

import { RealInvoiceAuthorizer } from "./real";
import { buildAuthorizationRequest } from "./request";
import {
  createFetchStub,
  createTestCredentials,
  TEST_ISSUER_CUIT,
  WSAA_ALREADY_AUTHENTICATED_FAULT,
  wsaaLoginResponse,
  wsfeCaeResponse,
  wsfeDummyResponse,
  wsfeLastAuthorizedResponse,
  wsfeQueryVoucherResponse,
  wsfeTokenError,
  type RecordedCall,
  type StubAnswer,
  type TestCredentials,
} from "./test-support";
import { ArcaRequestError, ArcaUnavailableError } from "./types";
import { signTra, WSAA_URLS } from "./wsaa";
import { WSFE_NAMESPACE, WSFE_URLS } from "./wsfe";

let credentials: TestCredentials;
let cacheDir: string;
beforeAll(() => {
  credentials = createTestCredentials();
  cacheDir = mkdtempSync(join(tmpdir(), "corralon-real-"));
});
afterAll(() => {
  rmSync(cacheDir, { recursive: true, force: true });
});

const START = new Date("2026-11-29T13:00:00Z");
const TWELVE_HOURS = 12 * 3_600_000;

const request = buildAuthorizationRequest({
  kind: "invoice",
  letter: "A",
  pointOfSale: 3,
  number: 126,
  issueDate: "2026-11-29",
  customer: { vatCondition: "vat_registered", docType: "cuit", docNumber: "20123456786" },
  totals: calculateDocumentTotals([{ quantity: "1", unitPrice: "100.00", vatRate: "21" }]),
});

const APPROVED = wsfeCaeResponse({
  result: "A",
  pointOfSale: 3,
  voucherType: 1,
  number: 126,
  issueDate: "20261129",
  cae: "76482915736284",
  caeDueDate: "20261209",
});

type WsfeHandler = (operation: string, call: RecordedCall, index: number) => StubAnswer;

/** Routes WSAA and WSFE calls; WSAA hands out a 12 h ticket per login, numbered. */
function setup(options: {
  wsfe: WsfeHandler;
  wsaa?: (index: number) => StubAnswer;
  now?: () => Date;
  ticketCachePath?: string;
}) {
  const now = options.now ?? (() => START);
  let logins = 0;
  let wsfeCalls = 0;
  const stub = createFetchStub((call) => {
    if (call.url === WSAA_URLS.homologation) {
      const index = logins;
      logins += 1;
      if (options.wsaa) return options.wsaa(index);
      return {
        body: wsaaLoginResponse({
          token: `token-${index}`,
          generatedAt: now(),
          expiresAt: new Date(now().getTime() + TWELVE_HOURS),
        }),
      };
    }
    expect(call.url).toBe(WSFE_URLS.homologation);
    const operation = call.soapAction.replace(/"/g, "").replace(WSFE_NAMESPACE, "");
    wsfeCalls += 1;
    return options.wsfe(operation, call, wsfeCalls - 1);
  });
  const authorizer = new RealInvoiceAuthorizer({
    environment: "homologation",
    cuit: TEST_ISSUER_CUIT,
    sign: (tra) => signTra(tra, credentials),
    timeoutMs: 100,
    fetch: stub.fetch,
    now,
    ticketCachePath: options.ticketCachePath,
  });
  const wsfeCallsOf = (operation: string) =>
    stub.calls.filter((call) => call.soapAction === `"${WSFE_NAMESPACE}${operation}"`);
  const loginCalls = () => stub.calls.filter((call) => call.url === WSAA_URLS.homologation);
  return { authorizer, stub, wsfeCallsOf, loginCalls };
}

describe("RealInvoiceAuthorizer.authorize", () => {
  it("logs in once, sends the ticket and returns the CAE", async () => {
    const { authorizer, wsfeCallsOf, loginCalls } = setup({ wsfe: () => ({ body: APPROVED }) });
    expect(authorizer.mode).toBe("real");
    const result = await authorizer.authorize(request);
    expect(result).toEqual({
      status: "authorized",
      cae: "76482915736284",
      caeDueDate: "2026-12-09",
      number: 126,
      observations: [],
    });
    const sent = wsfeCallsOf("FECAESolicitar")[0]!.body;
    expect(sent).toContain("<ar:Token>token-0</ar:Token>");
    expect(sent).toContain(`<ar:Cuit>${TEST_ISSUER_CUIT}</ar:Cuit>`);
    expect(loginCalls()[0]!.body).toContain("<wsaa:in0>");

    await authorizer.authorize(request);
    expect(loginCalls()).toHaveLength(1);
  });

  it("returns ARCA's rejection with its errors", async () => {
    const { authorizer } = setup({
      wsfe: () => ({
        body: wsfeCaeResponse({
          result: "R",
          pointOfSale: 3,
          voucherType: 1,
          number: 126,
          issueDate: "20261129",
          observations: [{ code: 10016, message: "El numero o fecha del comprobante no se corresponde con el proximo a autorizar." }],
          errors: [{ code: 10000, message: "Error de validacion" }],
        }),
      }),
    });
    expect(await authorizer.authorize(request)).toEqual({
      status: "rejected",
      errors: [{ code: 10000, message: "Error de validacion" }],
      observations: [{ code: 10016, message: "El numero o fecha del comprobante no se corresponde con el proximo a autorizar." }],
    });
  });

  it("returns an approval with observations", async () => {
    const { authorizer } = setup({
      wsfe: () => ({
        body: wsfeCaeResponse({
          result: "A",
          pointOfSale: 3,
          voucherType: 1,
          number: 126,
          issueDate: "20261129",
          cae: "76482915736284",
          caeDueDate: "20261209",
          observations: [{ code: 10217, message: "Observacion informativa" }],
        }),
      }),
    });
    expect(await authorizer.authorize(request)).toMatchObject({
      status: "authorized",
      observations: [{ code: 10217, message: "Observacion informativa" }],
    });
  });

  it("a timeout is unavailable and is NOT retried (ARCA may have authorized it)", async () => {
    const { authorizer, wsfeCallsOf } = setup({ wsfe: () => ({ hang: true }) });
    expect(await authorizer.authorize(request)).toMatchObject({ status: "unavailable", reason: "timeout" });
    expect(wsfeCallsOf("FECAESolicitar")).toHaveLength(1);
  });

  it("network errors and 5xx are unavailable", async () => {
    const network = setup({ wsfe: () => ({ error: new TypeError("fetch failed") }) });
    expect(await network.authorizer.authorize(request)).toMatchObject({ status: "unavailable", reason: "network" });
    const http = setup({ wsfe: () => ({ status: 502, body: "Bad Gateway" }) });
    expect(await http.authorizer.authorize(request)).toMatchObject({ status: "unavailable", reason: "http_error" });
  });

  it("WSAA down or refusing means unavailable without calling WSFE", async () => {
    const already = setup({
      wsfe: () => ({ body: APPROVED }),
      wsaa: () => ({ status: 500, body: WSAA_ALREADY_AUTHENTICATED_FAULT }),
    });
    expect(await already.authorizer.authorize(request)).toMatchObject({
      status: "unavailable",
      reason: "wsaa_already_authenticated",
    });
    expect(already.wsfeCallsOf("FECAESolicitar")).toHaveLength(0);

    const down = setup({ wsfe: () => ({ body: APPROVED }), wsaa: () => ({ hang: true }) });
    expect(await down.authorizer.authorize(request)).toMatchObject({ status: "unavailable", reason: "timeout" });
  });

  it("renews an expired ticket before calling WSFE", async () => {
    let now = START;
    const { authorizer, loginCalls, wsfeCallsOf } = setup({ wsfe: () => ({ body: APPROVED }), now: () => now });
    await authorizer.authorize(request);
    now = new Date(START.getTime() + TWELVE_HOURS + 60_000);
    await authorizer.authorize(request);
    expect(loginCalls()).toHaveLength(2);
    expect(wsfeCallsOf("FECAESolicitar")[1]!.body).toContain("<ar:Token>token-1</ar:Token>");
  });

  it("renews the ticket once when WSFE rejects the token (600) and repeats the call", async () => {
    const { authorizer, loginCalls, wsfeCallsOf } = setup({
      wsfe: (_, __, index) => ({ body: index === 0 ? wsfeTokenError("FECAESolicitar") : APPROVED }),
    });
    expect(await authorizer.authorize(request)).toMatchObject({ status: "authorized" });
    expect(loginCalls()).toHaveLength(2);
    expect(wsfeCallsOf("FECAESolicitar")).toHaveLength(2);

    const stubborn = setup({ wsfe: () => ({ body: wsfeTokenError("FECAESolicitar") }) });
    expect(await stubborn.authorizer.authorize(request)).toMatchObject({ status: "unavailable", reason: "wsfe_fault" });
    expect(stubborn.wsfeCallsOf("FECAESolicitar")).toHaveLength(2);
  });

  it("two concurrent calls rejected with the same old token re-login once and both succeed", async () => {
    const ticketCachePath = join(cacheDir, "race", "ta.json");
    const ticket = (token: string) => ({
      body: wsaaLoginResponse({ token, generatedAt: START, expiresAt: new Date(START.getTime() + TWELVE_HOURS) }),
    });
    const { authorizer, loginCalls, wsfeCallsOf } = setup({
      ticketCachePath,
      // Like WSAA: a second fresh ticket is refused while token-1 is valid.
      wsaa: (index) =>
        index === 0 ? ticket("token-0") : index === 1 ? ticket("token-1") : { status: 500, body: WSAA_ALREADY_AUTHENTICATED_FAULT },
      wsfe: (_, call, index) =>
        call.body.includes("<ar:Token>token-0</ar:Token>")
          ? // The second rejection arrives after the first call already renewed the ticket.
            { body: wsfeTokenError("FECAESolicitar"), delayMs: index === 1 ? 60 : 0 }
          : { body: APPROVED },
    });
    const results = await Promise.all([authorizer.authorize(request), authorizer.authorize(request)]);
    expect(results.map((result) => result.status)).toEqual(["authorized", "authorized"]);
    expect(loginCalls()).toHaveLength(2);
    expect(wsfeCallsOf("FECAESolicitar").filter((call) => call.body.includes("token-1"))).toHaveLength(2);
    // The fresh ticket is still in the file for the next process.
    expect(JSON.parse(readFileSync(ticketCachePath, "utf8"))).toHaveProperty(
      [`homologation:${TEST_ISSUER_CUIT}:wsfe`, "token"],
      "token-1",
    );
    // And still in memory: no further login.
    expect((await authorizer.authorize(request)).status).toBe("authorized");
    expect(loginCalls()).toHaveLength(2);
  });

  it("an approval for another number than requested is not trusted", async () => {
    const { authorizer } = setup({
      wsfe: () => ({
        body: wsfeCaeResponse({
          result: "A",
          pointOfSale: 3,
          voucherType: 1,
          number: 127,
          issueDate: "20261129",
          cae: "76482915736284",
          caeDueDate: "20261209",
        }),
      }),
    });
    expect(await authorizer.authorize(request)).toMatchObject({ status: "unavailable", reason: "invalid_response" });
  });

  it("a connection lost while reading the answer is response_interrupted (unavailable)", async () => {
    const { authorizer, wsfeCallsOf } = setup({ wsfe: () => ({ bodyError: new TypeError("terminated") }) });
    const result = await authorizer.authorize(request);
    expect(result).toMatchObject({ status: "unavailable", reason: "response_interrupted" });
    expect(result.status === "unavailable" && result.detail).toMatch(/while reading the body/);
    // Not retried: ARCA got the request.
    expect(wsfeCallsOf("FECAESolicitar")).toHaveLength(1);
  });

  it("throws for malformed requests before talking to ARCA", async () => {
    const { authorizer, stub } = setup({ wsfe: () => ({ body: APPROVED }) });
    await expect(authorizer.authorize({ ...request, number: -1 })).rejects.toThrow(/number/);
    expect(stub.calls).toHaveLength(0);
  });
});

describe("RealInvoiceAuthorizer production guard", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses production without ARCA_ALLOW_PRODUCTION=true, whatever built the options", () => {
    const options = {
      environment: "production" as const,
      cuit: TEST_ISSUER_CUIT,
      sign: (tra: string) => signTra(tra, credentials),
      timeoutMs: 100,
    };
    vi.stubEnv("ARCA_ALLOW_PRODUCTION", "");
    expect(() => new RealInvoiceAuthorizer(options)).toThrow(/ARCA_ALLOW_PRODUCTION=true/);
    vi.stubEnv("ARCA_ALLOW_PRODUCTION", "yes");
    expect(() => new RealInvoiceAuthorizer(options)).toThrow(/ARCA_ALLOW_PRODUCTION=true/);
    vi.stubEnv("ARCA_ALLOW_PRODUCTION", "true");
    expect(new RealInvoiceAuthorizer(options).environment).toBe("production");
  });
});

describe("RealInvoiceAuthorizer queries", () => {
  it("getLastAuthorizedNumber", async () => {
    const { authorizer, wsfeCallsOf } = setup({
      wsfe: () => ({ body: wsfeLastAuthorizedResponse({ pointOfSale: 3, voucherType: 1, number: 125 }) }),
    });
    expect(await authorizer.getLastAuthorizedNumber({ pointOfSale: 3, voucherType: 1 })).toBe(125);
    expect(wsfeCallsOf("FECompUltimoAutorizado")[0]!.body).toContain(
      "<ar:PtoVta>3</ar:PtoVta><ar:CbteTipo>1</ar:CbteTipo>",
    );
  });

  it("getLastAuthorizedNumber throws typed errors", async () => {
    const down = setup({ wsfe: () => ({ hang: true }) });
    await expect(down.authorizer.getLastAuthorizedNumber({ pointOfSale: 3, voucherType: 1 })).rejects.toBeInstanceOf(
      ArcaUnavailableError,
    );
    const errors = setup({
      wsfe: () => ({
        body: wsfeLastAuthorizedResponse({
          pointOfSale: 9,
          voucherType: 1,
          number: 0,
          errors: [{ code: 11002, message: "Punto de venta no habilitado" }],
        }),
      }),
    });
    const error = await errors.authorizer.getLastAuthorizedNumber({ pointOfSale: 9, voucherType: 1 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ArcaRequestError);
    expect((error as ArcaRequestError).errors).toEqual([{ code: 11002, message: "Punto de venta no habilitado" }]);
  });

  it("queryVoucher finds an authorized voucher or returns null", async () => {
    const { authorizer } = setup({
      wsfe: (_, call) => ({
        body: call.body.includes("<ar:CbteNro>126</ar:CbteNro>")
          ? wsfeQueryVoucherResponse({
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
            })
          : wsfeQueryVoucherResponse({ found: false }),
      }),
    });
    expect(await authorizer.queryVoucher({ pointOfSale: 3, voucherType: 1, number: 126 })).toMatchObject({
      cae: "76482915736284",
      total: "121.00",
    });
    expect(await authorizer.queryVoucher({ pointOfSale: 3, voucherType: 1, number: 127 })).toBeNull();
  });

  it("health uses FEDummy without logging in", async () => {
    const { authorizer, loginCalls } = setup({ wsfe: () => ({ body: wsfeDummyResponse() }) });
    expect(await authorizer.health()).toEqual({ appServer: "OK", dbServer: "OK", authServer: "OK" });
    expect(loginCalls()).toHaveLength(0);
  });
});
