import { describe, expect, it } from "vitest";

import { isLocalDatabaseUrl } from "./env";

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
