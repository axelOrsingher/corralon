import { afterEach, describe, expect, it, vi } from "vitest";

import { getResettableDatabaseUrl } from "./reset-database";

const LOCAL_URL = "postgres://corralon:corralon@127.0.0.1:5433/corralon";

describe("getResettableDatabaseUrl", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns a local DATABASE_URL outside production", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DATABASE_URL", LOCAL_URL);
    expect(getResettableDatabaseUrl("db:seed")).toBe(LOCAL_URL);
  });

  it("refuses to run with NODE_ENV=production, even against a local database", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_URL", LOCAL_URL);
    expect(() => getResettableDatabaseUrl("db:seed")).toThrow(/db:seed.*NODE_ENV=production/);
  });

  it.each([
    "postgres://user:pass@db.example.com:5432/corralon",
    "postgres://user:pass@localhost.example.com/corralon",
    "not a url",
  ])("refuses a host that is not this machine: %s", (url) => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DATABASE_URL", url);
    expect(() => getResettableDatabaseUrl("db:reset")).toThrow(/db:reset.*localhost or 127\.0\.0\.1/);
  });

  it("fails when DATABASE_URL is missing", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DATABASE_URL", "");
    expect(() => getResettableDatabaseUrl("db:reset")).toThrow(/DATABASE_URL is not set/);
  });
});
