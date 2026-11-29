import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { getArcaEnv, type ArcaEnv } from "@/server/env";

import { parseCredentials } from "./credentials";
import {
  createInvoiceAuthorizer,
  getInvoiceAuthorizer,
  MockInvoiceAuthorizer,
  RealInvoiceAuthorizer,
  resetInvoiceAuthorizerForTests,
} from "./index";
import { createFetchStub, createTestCredentials, TEST_ISSUER_CUIT, wsfeDummyResponse, type TestCredentials } from "./test-support";

// `server-only` throws outside a React Server Components bundle; under Vitest it is a no-op.
vi.mock("server-only", () => ({}));

let dir: string;
let good: TestCredentials;
let paths: { cert: string; key: string; encryptedKey: string; otherCert: string; expiredCert: string };

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "corralon-arca-"));
  good = createTestCredentials();
  const encrypted = createTestCredentials({ passphrase: "s3creto" });
  const other = createTestCredentials();
  const expired = createTestCredentials({
    notBefore: new Date(Date.now() - 400 * 86_400_000),
    notAfter: new Date(Date.now() - 86_400_000),
  });
  paths = {
    cert: join(dir, "cert.pem"),
    key: join(dir, "key.pem"),
    encryptedKey: join(dir, "encrypted-key.pem"),
    otherCert: join(dir, "other-cert.pem"),
    expiredCert: join(dir, "expired-cert.pem"),
  };
  writeFileSync(paths.cert, good.certificatePem);
  writeFileSync(paths.key, good.privateKeyPem);
  writeFileSync(paths.otherCert, other.certificatePem);
  writeFileSync(join(dir, "encrypted-cert.pem"), encrypted.certificatePem);
  writeFileSync(paths.encryptedKey, encrypted.privateKeyPem);
  writeFileSync(paths.expiredCert, expired.certificatePem);
  // Expired certificate needs its own key.
  writeFileSync(join(dir, "expired-key.pem"), expired.privateKeyPem);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetInvoiceAuthorizerForTests();
});

function env(overrides: Partial<ArcaEnv>): ArcaEnv {
  return {
    mode: "real",
    environment: "homologation",
    cuit: TEST_ISSUER_CUIT,
    certPath: paths.cert,
    keyPath: paths.key,
    keyPassphrase: null,
    ticketCachePath: null,
    timeoutMs: 5000,
    mockFailure: null,
    ...overrides,
  };
}

describe("createInvoiceAuthorizer", () => {
  it("mock mode by default, with the failure injection of ARCA_MOCK_FAIL", async () => {
    const mock = createInvoiceAuthorizer(env({ mode: "mock" }));
    expect(mock).toBeInstanceOf(MockInvoiceAuthorizer);
    const failing = createInvoiceAuthorizer(env({ mode: "mock", mockFailure: "unavailable" }));
    await expect(failing.getLastAuthorizedNumber({ pointOfSale: 1, voucherType: 6 })).rejects.toThrow(/unavailable/);
    expect(() => createInvoiceAuthorizer(env({ mode: "mock", mockFailure: "nope" }))).toThrow(/ARCA_MOCK_FAIL/);
  });

  it("real mode with valid credentials", async () => {
    const stub = createFetchStub(() => ({ body: wsfeDummyResponse() }));
    const real = createInvoiceAuthorizer(env({}), { fetch: stub.fetch });
    expect(real).toBeInstanceOf(RealInvoiceAuthorizer);
    expect(await (real as RealInvoiceAuthorizer).health()).toMatchObject({ appServer: "OK" });
    expect(stub.calls[0]!.url).toBe("https://wswhomo.afip.gov.ar/wsfev1/service.asmx");
  });

  it("real mode validates the configuration up front with clear errors", () => {
    expect(() => createInvoiceAuthorizer(env({ cuit: "30712345670" }))).toThrow(/ARCA_CUIT/);
    expect(() => createInvoiceAuthorizer(env({ certPath: join(dir, "missing.pem") }))).toThrow(
      /Cannot read the ARCA certificate/,
    );
    expect(() => createInvoiceAuthorizer(env({ certPath: paths.otherCert }))).toThrow(/does not belong/);
    expect(() =>
      createInvoiceAuthorizer(env({ certPath: paths.expiredCert, keyPath: join(dir, "expired-key.pem") })),
    ).toThrow(/expired/);
    expect(() => createInvoiceAuthorizer(env({ keyPath: paths.cert }))).toThrow(/private key cannot be read/);
  });

  it("a hand-built env cannot reach production without ARCA_ALLOW_PRODUCTION=true", () => {
    vi.stubEnv("ARCA_ALLOW_PRODUCTION", "");
    expect(() => createInvoiceAuthorizer(env({ environment: "production" }))).toThrow(/ARCA_ALLOW_PRODUCTION=true/);
    vi.stubEnv("ARCA_ALLOW_PRODUCTION", "true");
    expect(createInvoiceAuthorizer(env({ environment: "production" }))).toBeInstanceOf(RealInvoiceAuthorizer);
  });

  it("decrypts a key protected with ARCA_KEY_PASSPHRASE", () => {
    const certPath = join(dir, "encrypted-cert.pem");
    expect(() => createInvoiceAuthorizer(env({ certPath, keyPath: paths.encryptedKey }))).toThrow(/ARCA_KEY_PASSPHRASE/);
    expect(
      createInvoiceAuthorizer(env({ certPath, keyPath: paths.encryptedKey, keyPassphrase: "s3creto" })),
    ).toBeInstanceOf(RealInvoiceAuthorizer);
  });

  it("parseCredentials hands the signer an unencrypted PKCS#8 key and the validity", () => {
    const loaded = parseCredentials(good.certificatePem, good.privateKeyPem);
    expect(loaded.privateKeyPem).toContain("BEGIN PRIVATE KEY");
    expect(loaded.validTo.getTime()).toBeGreaterThan(Date.now());
    expect(loaded.subject).toContain("corralon-test");
  });
});

describe("getInvoiceAuthorizer", () => {
  it("is a process-wide singleton chosen by ARCA_MODE (mock by default)", () => {
    vi.stubEnv("ARCA_MODE", "");
    const first = getInvoiceAuthorizer();
    expect(first.mode).toBe("mock");
    expect(getInvoiceAuthorizer()).toBe(first);
  });

  it("fails loudly on a bad ARCA_MODE", () => {
    vi.stubEnv("ARCA_MODE", "sandbox");
    expect(() => getInvoiceAuthorizer()).toThrow(/ARCA_MODE/);
  });
});

describe("getArcaEnv", () => {
  it("defaults to mock and homologation", () => {
    for (const name of ["ARCA_MODE", "ARCA_ENV", "ARCA_CUIT", "ARCA_CERT_PATH", "ARCA_KEY_PATH", "ARCA_TIMEOUT_MS", "ARCA_MOCK_FAIL"]) {
      vi.stubEnv(name, "");
    }
    expect(getArcaEnv()).toMatchObject({ mode: "mock", environment: "homologation", timeoutMs: 20_000, cuit: null });
  });

  it("real mode requires CUIT, certificate and key", () => {
    vi.stubEnv("ARCA_MODE", "real");
    vi.stubEnv("ARCA_CUIT", "");
    vi.stubEnv("ARCA_CERT_PATH", "");
    vi.stubEnv("ARCA_KEY_PATH", "");
    expect(() => getArcaEnv()).toThrow("ARCA_MODE=real needs ARCA_CUIT, ARCA_CERT_PATH, ARCA_KEY_PATH");
    vi.stubEnv("ARCA_CUIT", "30-71234567-1");
    vi.stubEnv("ARCA_CERT_PATH", "/etc/corralon/arca.crt");
    vi.stubEnv("ARCA_KEY_PATH", "/etc/corralon/arca.key");
    expect(getArcaEnv()).toMatchObject({ mode: "real", cuit: TEST_ISSUER_CUIT });
  });

  it("production needs ARCA_ALLOW_PRODUCTION=true as well", () => {
    vi.stubEnv("ARCA_MODE", "real");
    vi.stubEnv("ARCA_ENV", "production");
    vi.stubEnv("ARCA_CUIT", TEST_ISSUER_CUIT);
    vi.stubEnv("ARCA_CERT_PATH", "/c");
    vi.stubEnv("ARCA_KEY_PATH", "/k");
    vi.stubEnv("ARCA_ALLOW_PRODUCTION", "");
    expect(() => getArcaEnv()).toThrow(/ARCA_ALLOW_PRODUCTION=true/);
    vi.stubEnv("ARCA_ALLOW_PRODUCTION", "true");
    expect(getArcaEnv().environment).toBe("production");
  });

  it("rejects invalid values", () => {
    vi.stubEnv("ARCA_ENV", "testing");
    expect(() => getArcaEnv()).toThrow(/ARCA_ENV/);
    vi.stubEnv("ARCA_ENV", "");
    vi.stubEnv("ARCA_TIMEOUT_MS", "fast");
    expect(() => getArcaEnv()).toThrow(/ARCA_TIMEOUT_MS/);
  });
});
