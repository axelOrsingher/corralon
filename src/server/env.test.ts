import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EXAMPLE_SESSION_SECRET, getSessionSecret, isLocalDatabaseUrl, showDemoUsers } from "./env";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getSessionSecret", () => {
  const RANDOM_SECRET = "k3Jq9ZtW1xPz7LmN4vBc8RdF2hGs6YuA0eTiOQ";

  it("knows the literal that .env.example ships", () => {
    const example = readFileSync(
      fileURLToPath(new URL("../../.env.example", import.meta.url)),
      "utf8",
    );
    expect(example.split(/\r?\n/)).toContain(`SESSION_SECRET=${EXAMPLE_SESSION_SECRET}`);
  });

  it("rejects a missing or short secret", () => {
    vi.stubEnv("SESSION_SECRET", "");
    expect(() => getSessionSecret()).toThrow(/SESSION_SECRET/);
    vi.stubEnv("SESSION_SECRET", "too-short");
    expect(() => getSessionSecret()).toThrow(/shorter than 32/);
  });

  it("accepts the example secret in development and test", () => {
    vi.stubEnv("SESSION_SECRET", EXAMPLE_SESSION_SECRET);
    vi.stubEnv("NODE_ENV", "development");
    expect(getSessionSecret()).toBe(EXAMPLE_SESSION_SECRET);
  });

  it("rejects the example secret in production", () => {
    vi.stubEnv("SESSION_SECRET", EXAMPLE_SESSION_SECRET);
    vi.stubEnv("NODE_ENV", "production");
    expect(() => getSessionSecret()).toThrow(/\.env\.example/);
  });

  it("accepts another secret in production", () => {
    vi.stubEnv("SESSION_SECRET", RANDOM_SECRET);
    vi.stubEnv("NODE_ENV", "production");
    expect(getSessionSecret()).toBe(RANDOM_SECRET);
  });
});

describe("showDemoUsers", () => {
  it('is on only when SHOW_DEMO_USERS is exactly "true"', () => {
    vi.stubEnv("SHOW_DEMO_USERS", "true");
    expect(showDemoUsers()).toBe(true);
    for (const value of ["", "false", "1", "TRUE"]) {
      vi.stubEnv("SHOW_DEMO_USERS", value);
      expect(showDemoUsers()).toBe(false);
    }
  });
});

describe("isLocalDatabaseUrl", () => {
  it.each([
    "postgres://corralon:corralon@localhost:5433/corralon",
    "postgresql://corralon:corralon@127.0.0.1:5433/corralon",
    "postgres://user@LOCALHOST/db",
  ])("accepts %s", (url) => {
    expect(isLocalDatabaseUrl(url)).toBe(true);
  });

  it.each([
    "postgres://user:pass@db.example.com:5432/corralon",
    "postgres://user:pass@localhost.example.com/corralon",
    "postgres://localhost:pass@10.0.0.5/corralon",
    "postgres://user:pass@db.example.com/localhost",
    "postgres://user:pass@db.example.com/db?host=127.0.0.1",
    "not a url",
    "",
  ])("rejects %s", (url) => {
    expect(isLocalDatabaseUrl(url)).toBe(false);
  });
});
