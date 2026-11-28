import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { users } from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";

import { authenticate } from "./login";
import { hashPassword } from "./password";

let testDb: TestDb;
let anaId: number;

beforeAll(async () => {
  testDb = await createTestDb();
  const passwordHash = await hashPassword("demo1234");
  const rows = await testDb.db
    .insert(users)
    .values([
      { name: "Ana", email: "Ana@Corralon.test", passwordHash, role: "counter" },
      { name: "Beto", email: "beto@corralon.test", passwordHash, role: "warehouse", active: false },
    ])
    .returning();
  anaId = rows[0].id;
});

afterAll(async () => {
  await testDb.close();
});

describe("authenticate", () => {
  it("returns id, name and role for the right email and password", async () => {
    expect(await authenticate(testDb.db, "Ana@Corralon.test", "demo1234")).toEqual({
      id: anaId,
      name: "Ana",
      role: "counter",
    });
  });

  it("matches the email ignoring case and surrounding spaces", async () => {
    const user = await authenticate(testDb.db, "  ANA@corralon.TEST ", "demo1234");
    expect(user?.id).toBe(anaId);
  });

  it("rejects a wrong password", async () => {
    expect(await authenticate(testDb.db, "ana@corralon.test", "demo12345")).toBeNull();
    expect(await authenticate(testDb.db, "ana@corralon.test", "")).toBeNull();
  });

  it("rejects an unknown email", async () => {
    expect(await authenticate(testDb.db, "nadie@corralon.test", "demo1234")).toBeNull();
  });

  it("rejects an inactive user even with the right password", async () => {
    expect(await authenticate(testDb.db, "beto@corralon.test", "demo1234")).toBeNull();
  });

  it("does not treat the email as a pattern", async () => {
    expect(await authenticate(testDb.db, "%@corralon.test", "demo1234")).toBeNull();
  });
});
