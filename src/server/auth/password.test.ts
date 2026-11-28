import { describe, expect, it } from "vitest";

import { hashPassword, verifyPassword } from "./password";

describe("password hashing", () => {
  it("verifies the password it hashed and rejects another one", async () => {
    const stored = await hashPassword("demo1234");
    expect(stored).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(await verifyPassword("demo1234", stored)).toBe(true);
    expect(await verifyPassword("demo12345", stored)).toBe(false);
    expect(await verifyPassword("", stored)).toBe(false);
  });

  it("salts: the same password hashes differently each time", async () => {
    expect(await hashPassword("demo1234")).not.toBe(await hashPassword("demo1234"));
  });

  it("rejects stored values that are not a scrypt hash", async () => {
    expect(await verifyPassword("demo1234", "")).toBe(false);
    expect(await verifyPassword("demo1234", "demo1234")).toBe(false);
    expect(await verifyPassword("demo1234", "bcrypt$aa$bb")).toBe(false);
    expect(await verifyPassword("demo1234", "scrypt$aa$bb")).toBe(false);
  });
});
