import { createHash, verify } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import forge from "node-forge";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createFetchStub,
  createTestCredentials,
  WSAA_ALREADY_AUTHENTICATED_FAULT,
  wsaaFault,
  wsaaLoginResponse,
  type TestCredentials,
} from "./test-support";
import {
  buildLoginCmsEnvelope,
  buildTra,
  formatArgentinaDateTime,
  loginCms,
  parseLoginTicketResponse,
  signTra,
  WsaaTicketProvider,
  WSAA_URLS,
} from "./wsaa";

let credentials: TestCredentials;
let cacheDir: string;

beforeAll(() => {
  credentials = createTestCredentials();
  cacheDir = mkdtempSync(join(tmpdir(), "corralon-wsaa-"));
});

afterAll(() => {
  rmSync(cacheDir, { recursive: true, force: true });
});

const NOW = new Date("2026-11-29T12:00:00Z");

describe("TRA", () => {
  it("formats times in Argentina's offset", () => {
    expect(formatArgentinaDateTime(NOW)).toBe("2026-11-29T09:00:00-03:00");
  });

  it("asks for the service with a window around now", () => {
    const tra = buildTra({ service: "wsfe", now: NOW, uniqueId: 42 });
    expect(tra).toBe(
      '<?xml version="1.0" encoding="UTF-8"?><loginTicketRequest version="1.0"><header><uniqueId>42</uniqueId>' +
        "<generationTime>2026-11-29T08:50:00-03:00</generationTime>" +
        "<expirationTime>2026-11-29T09:10:00-03:00</expirationTime></header>" +
        "<service>wsfe</service></loginTicketRequest>",
    );
    expect(buildTra({ service: "wsfe", now: NOW })).toContain(`<uniqueId>${NOW.getTime() / 1000}</uniqueId>`);
  });
});

describe("signTra (CMS / PKCS#7)", () => {
  it("produces SignedData with the TRA embedded and a valid SHA-256 RSA signature", () => {
    const tra = buildTra({ service: "wsfe", now: NOW, uniqueId: 7 });
    const cms = signTra(tra, credentials);
    expect(cms).toMatch(/^[A-Za-z0-9+/]+=*$/);

    const der = forge.util.decode64(cms);
    // forge can read it back as a PKCS#7 message carrying our certificate.
    const message = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(der)) as unknown as {
      certificates: forge.pki.Certificate[];
    };
    expect(forge.pki.certificateToPem(message.certificates[0]!).replace(/\r/g, "")).toBe(
      credentials.certificatePem.replace(/\r/g, ""),
    );

    // Walk the ASN.1: ContentInfo { signedData, [0] SignedData { version, digestAlgorithms,
    // contentInfo { data, [0] OCTET STRING }, [0] certificates, signerInfos } }.
    const root = forge.asn1.fromDer(der);
    const rootParts = root.value as forge.asn1.Asn1[];
    expect(forge.asn1.derToOid(rootParts[0]!.value as string)).toBe(forge.pki.oids.signedData);
    const signedData = ((rootParts[1]!.value as forge.asn1.Asn1[])[0]!.value as forge.asn1.Asn1[]);
    const digestAlgorithm = ((signedData[1]!.value as forge.asn1.Asn1[])[0]!.value as forge.asn1.Asn1[])[0]!;
    expect(forge.asn1.derToOid(digestAlgorithm.value as string)).toBe(forge.pki.oids.sha256);

    const contentInfo = signedData[2]!.value as forge.asn1.Asn1[];
    expect(forge.asn1.derToOid(contentInfo[0]!.value as string)).toBe(forge.pki.oids.data);
    // Not detached: the TRA itself is inside.
    const content = (contentInfo[1]!.value as forge.asn1.Asn1[])[0]!;
    expect(forge.util.decodeUtf8(content.value as string)).toBe(tra);

    const signerInfos = signedData[signedData.length - 1]!.value as forge.asn1.Asn1[];
    const signer = signerInfos[0]!.value as forge.asn1.Asn1[];
    const authenticated = signer[3]!;
    expect(authenticated.tagClass).toBe(forge.asn1.Class.CONTEXT_SPECIFIC);
    const signature = signer[5]!.value as string;

    // messageDigest attribute = SHA-256 of the TRA.
    const attributes = authenticated.value as forge.asn1.Asn1[];
    const digestAttribute = attributes.find(
      (attribute) =>
        forge.asn1.derToOid((attribute.value as forge.asn1.Asn1[])[0]!.value as string) ===
        forge.pki.oids.messageDigest,
    )!;
    const digest = ((digestAttribute.value as forge.asn1.Asn1[])[1]!.value as forge.asn1.Asn1[])[0]!.value as string;
    expect(Buffer.from(digest, "binary").toString("hex")).toBe(createHash("sha256").update(tra).digest("hex"));

    // The signature covers the DER of the attributes as a SET (RFC 5652, 5.4).
    const signedAttributes = forge.asn1.create(
      forge.asn1.Class.UNIVERSAL,
      forge.asn1.Type.SET,
      true,
      attributes,
    );
    const signedBytes = Buffer.from(forge.asn1.toDer(signedAttributes).getBytes(), "binary");
    expect(verify("sha256", signedBytes, credentials.certificatePem, Buffer.from(signature, "binary"))).toBe(true);
    expect(
      verify("sha256", Buffer.from("tampered"), credentials.certificatePem, Buffer.from(signature, "binary")),
    ).toBe(false);
  });

  it("wraps the CMS in the loginCms SOAP envelope", () => {
    const envelope = buildLoginCmsEnvelope("QUJD");
    expect(envelope).toContain('xmlns:wsaa="http://wsaa.view.sua.dvadac.desein.afip.gov"');
    expect(envelope).toContain("<wsaa:loginCms><wsaa:in0>QUJD</wsaa:in0></wsaa:loginCms>");
  });
});

describe("loginCms", () => {
  it("parses the ticket out of loginCmsReturn", async () => {
    const generatedAt = new Date("2026-11-29T12:00:00Z");
    const expiresAt = new Date("2026-11-30T00:00:00Z");
    const stub = createFetchStub(() => ({ body: wsaaLoginResponse({ token: "T0K", sign: "S1G", generatedAt, expiresAt }) }));
    const result = await loginCms({ url: WSAA_URLS.homologation, cmsBase64: "QUJD", timeoutMs: 1000, fetch: stub.fetch });
    expect(result).toEqual({ ok: true, ticket: { token: "T0K", sign: "S1G", generatedAt, expiresAt } });
    expect(stub.calls[0]).toMatchObject({ url: "https://wsaahomo.afip.gov.ar/ws/services/LoginCms", soapAction: '""' });
  });

  it("maps faults: already authenticated vs. anything else", async () => {
    const already = createFetchStub(() => ({ status: 500, body: WSAA_ALREADY_AUTHENTICATED_FAULT }));
    expect(await loginCms({ url: "x", cmsBase64: "A", timeoutMs: 1000, fetch: already.fetch })).toMatchObject({
      ok: false,
      reason: "wsaa_already_authenticated",
    });
    const expired = createFetchStub(() => ({
      status: 500,
      body: wsaaFault("cms.cert.expired", "Certificado expirado"),
    }));
    expect(await loginCms({ url: "x", cmsBase64: "A", timeoutMs: 1000, fetch: expired.fetch })).toEqual({
      ok: false,
      reason: "wsaa_fault",
      detail: "cms.cert.expired: Certificado expirado",
    });
  });

  it("maps network errors, timeouts, 5xx and garbage to unavailable reasons", async () => {
    const cases = [
      [{ error: new TypeError("fetch failed") }, "network"],
      [{ hang: true }, "timeout"],
      [{ status: 503, body: "<html>Service Unavailable</html>" }, "http_error"],
      [{ status: 200, body: "not xml at all" }, "invalid_response"],
    ] as const;
    for (const [answer, reason] of cases) {
      const stub = createFetchStub(() => answer);
      expect(await loginCms({ url: "x", cmsBase64: "A", timeoutMs: 50, fetch: stub.fetch })).toMatchObject({
        ok: false,
        reason,
      });
    }
  });

  it("rejects a ticket without credentials", () => {
    expect(() => parseLoginTicketResponse("<loginTicketResponse><header/></loginTicketResponse>")).toThrow();
  });
});

describe("WsaaTicketProvider", () => {
  function provider(options: { fetch: ReturnType<typeof createFetchStub>["fetch"]; now: () => Date; cachePath?: string }) {
    return new WsaaTicketProvider({
      url: WSAA_URLS.homologation,
      service: "wsfe",
      sign: (tra) => signTra(tra, credentials),
      timeoutMs: 1000,
      cacheKey: "homologation:30712345671:wsfe",
      ...options,
    });
  }

  it("reuses the ticket until shortly before it expires, then renews it", async () => {
    let now = NOW;
    const stub = createFetchStub((_, index) => ({
      body: wsaaLoginResponse({
        token: `token-${index}`,
        generatedAt: now,
        expiresAt: new Date(now.getTime() + 12 * 3_600_000),
      }),
    }));
    const tickets = provider({ fetch: stub.fetch, now: () => now });
    expect((await tickets.getTicket()).ok && stub.calls.length).toBe(1);
    now = new Date(NOW.getTime() + 11 * 3_600_000);
    const same = await tickets.getTicket();
    expect(same.ok && same.ticket.token).toBe("token-0");
    expect(stub.calls).toHaveLength(1);
    // 5 minutes before expiry is inside the renewal margin.
    now = new Date(NOW.getTime() + 12 * 3_600_000 - 5 * 60_000);
    const renewed = await tickets.getTicket();
    expect(renewed.ok && renewed.ticket.token).toBe("token-1");
    expect(stub.calls).toHaveLength(2);
  });

  it("runs a single login for concurrent callers", async () => {
    const stub = createFetchStub(() => ({
      body: wsaaLoginResponse({ generatedAt: NOW, expiresAt: new Date(NOW.getTime() + 12 * 3_600_000) }),
    }));
    const tickets = provider({ fetch: stub.fetch, now: () => NOW });
    const results = await Promise.all([tickets.getTicket(), tickets.getTicket(), tickets.getTicket()]);
    expect(results.every((result) => result.ok)).toBe(true);
    expect(stub.calls).toHaveLength(1);
  });

  it("keeps the ticket in the cache file across restarts (private file)", async () => {
    const cachePath = join(cacheDir, "restart", "ta.json");
    const stub = createFetchStub(() => ({
      body: wsaaLoginResponse({ token: "persisted", generatedAt: NOW, expiresAt: new Date(NOW.getTime() + 12 * 3_600_000) }),
    }));
    await provider({ fetch: stub.fetch, now: () => NOW, cachePath }).getTicket();
    expect(JSON.parse(readFileSync(cachePath, "utf8"))).toHaveProperty(["homologation:30712345671:wsfe", "token"], "persisted");
    if (process.platform !== "win32") expect(statSync(cachePath).mode & 0o077).toBe(0);

    // A new process: WSAA would refuse a new ticket, but the file has it.
    const refusing = createFetchStub(() => ({ status: 500, body: WSAA_ALREADY_AUTHENTICATED_FAULT }));
    const result = await provider({ fetch: refusing.fetch, now: () => NOW, cachePath }).getTicket();
    expect(result.ok && result.ticket.token).toBe("persisted");
    expect(refusing.calls).toHaveLength(0);
  });

  it("reports already-authenticated when the valid ticket was lost", async () => {
    const refusing = createFetchStub(() => ({ status: 500, body: WSAA_ALREADY_AUTHENTICATED_FAULT }));
    const result = await provider({ fetch: refusing.fetch, now: () => NOW, cachePath: join(cacheDir, "lost.json") }).getTicket();
    expect(result).toMatchObject({ ok: false, reason: "wsaa_already_authenticated" });
  });

  it("ignores an expired ticket in the cache file and logs in again", async () => {
    const cachePath = join(cacheDir, "expired.json");
    const old = createFetchStub(() => ({
      body: wsaaLoginResponse({ token: "old", generatedAt: NOW, expiresAt: new Date(NOW.getTime() + 3_600_000) }),
    }));
    await provider({ fetch: old.fetch, now: () => NOW, cachePath }).getTicket();
    const later = new Date(NOW.getTime() + 2 * 3_600_000);
    const fresh = createFetchStub(() => ({
      body: wsaaLoginResponse({ token: "fresh", generatedAt: later, expiresAt: new Date(later.getTime() + 12 * 3_600_000) }),
    }));
    const result = await provider({ fetch: fresh.fetch, now: () => later, cachePath }).getTicket();
    expect(result.ok && result.ticket.token).toBe("fresh");
    expect(fresh.calls).toHaveLength(1);
  });

  it("invalidate forgets the ticket in memory and in the file", async () => {
    const cachePath = join(cacheDir, "invalidate.json");
    const stub = createFetchStub((_, index) => ({
      body: wsaaLoginResponse({ token: `t${index}`, generatedAt: NOW, expiresAt: new Date(NOW.getTime() + 12 * 3_600_000) }),
    }));
    const tickets = provider({ fetch: stub.fetch, now: () => NOW, cachePath });
    await tickets.getTicket();
    await tickets.invalidate("t0");
    expect(JSON.parse(readFileSync(cachePath, "utf8"))).toEqual({});
    const result = await tickets.getTicket();
    expect(result.ok && result.ticket.token).toBe("t1");
  });

  it("invalidate with a stale token keeps the fresh ticket in memory and in the file", async () => {
    const cachePath = join(cacheDir, "stale.json");
    const stub = createFetchStub((_, index) =>
      index < 2
        ? { body: wsaaLoginResponse({ token: `t${index}`, generatedAt: NOW, expiresAt: new Date(NOW.getTime() + 12 * 3_600_000) }) }
        : { status: 500, body: WSAA_ALREADY_AUTHENTICATED_FAULT },
    );
    const tickets = provider({ fetch: stub.fetch, now: () => NOW, cachePath });
    await tickets.getTicket();
    await tickets.invalidate("t0");
    expect((await tickets.getTicket()).ok).toBe(true);
    // A late caller that also failed with t0 must not throw t1 away.
    await tickets.invalidate("t0");
    const after = await tickets.getTicket();
    expect(after.ok && after.ticket.token).toBe("t1");
    expect(JSON.parse(readFileSync(cachePath, "utf8"))).toHaveProperty(["homologation:30712345671:wsfe", "token"], "t1");
    expect(stub.calls).toHaveLength(2);

    // Another process (same file) with the stale token in memory does not clear the file either.
    const other = provider({ fetch: stub.fetch, now: () => NOW, cachePath });
    await other.invalidate("t0");
    const fromFile = await other.getTicket();
    expect(fromFile.ok && fromFile.ticket.token).toBe("t1");
    expect(stub.calls).toHaveLength(2);
  });

  it("writes the cache through an unpredictable temporary file", async () => {
    const cachePath = join(cacheDir, "temp", "ta.json");
    mkdirSync(dirname(cachePath), { recursive: true });
    // The old predictable name: whatever sits there must not be written through or used.
    const predictable = `${cachePath}.${process.pid}.tmp`;
    writeFileSync(predictable, "planted");
    const stub = createFetchStub(() => ({
      body: wsaaLoginResponse({ token: "safe", generatedAt: NOW, expiresAt: new Date(NOW.getTime() + 12 * 3_600_000) }),
    }));
    await provider({ fetch: stub.fetch, now: () => NOW, cachePath }).getTicket();
    expect(readFileSync(predictable, "utf8")).toBe("planted");
    expect(JSON.parse(readFileSync(cachePath, "utf8"))).toHaveProperty(["homologation:30712345671:wsfe", "token"], "safe");
    // No temporary files left behind besides the planted one.
    expect(readdirSync(dirname(cachePath)).sort()).toEqual(["ta.json", `ta.json.${process.pid}.tmp`]);
  });

  it.skipIf(process.platform === "win32")("creates the directory 0700 and tightens an existing file to 0600", async () => {
    const directory = join(cacheDir, "modes", "nested");
    const cachePath = join(directory, "ta.json");
    const stub = createFetchStub(() => ({
      body: wsaaLoginResponse({ token: "m", generatedAt: NOW, expiresAt: new Date(NOW.getTime() + 12 * 3_600_000) }),
    }));
    await provider({ fetch: stub.fetch, now: () => NOW, cachePath }).getTicket();
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    expect(statSync(cachePath).mode & 0o777).toBe(0o600);

    // A file left world-readable (copied by hand, older version) is fixed when read.
    chmodSync(cachePath, 0o644);
    const result = await provider({ fetch: stub.fetch, now: () => NOW, cachePath }).getTicket();
    expect(result.ok && result.ticket.token).toBe("m");
    expect(statSync(cachePath).mode & 0o777).toBe(0o600);
  });

  it("reports a signing failure as a WSAA problem without calling WSAA", async () => {
    const stub = createFetchStub(() => ({ body: "" }));
    const tickets = new WsaaTicketProvider({
      url: "x",
      service: "wsfe",
      sign: () => {
        throw new Error("bad key");
      },
      timeoutMs: 1000,
      cacheKey: "k",
      fetch: stub.fetch,
    });
    expect(await tickets.getTicket()).toMatchObject({ ok: false, reason: "wsaa_fault" });
    expect(stub.calls).toHaveLength(0);
  });
});
