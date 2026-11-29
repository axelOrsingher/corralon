import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DomainError } from "@/domain/errors";
import { auditLog, company, users } from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";

import { getCompanySettings, setMonotaxInvoiceLetter } from "./company";

let testDb: TestDb;
let actor: { userId: number };

beforeAll(async () => {
  testDb = await createTestDb();
  const [user] = await testDb.db
    .insert(users)
    .values({ name: "Laura", email: "laura@corralon.test", passwordHash: "x", role: "admin" })
    .returning();
  actor = { userId: user!.id };
});

afterAll(async () => {
  await testDb.close();
});

describe("company settings", () => {
  it("throws company_not_configured while there is no company", async () => {
    await expect(getCompanySettings(testDb.db)).rejects.toMatchObject({
      code: "company_not_configured",
    });
    await expect(
      setMonotaxInvoiceLetter(testDb.db, { letter: "B" }, actor),
    ).rejects.toBeInstanceOf(DomainError);
  });

  it("changes the monotax invoice letter and audits who changed it, from what to what", async () => {
    await testDb.db.insert(company).values({
      legalName: "Corralón de Prueba S.A.",
      taxId: "30715832469",
      vatCondition: "vat_registered",
      arcaPointOfSale: 3,
    });
    expect((await getCompanySettings(testDb.db)).monotaxInvoiceLetter).toBe("A");

    const updated = await setMonotaxInvoiceLetter(testDb.db, { letter: "B" }, actor);
    expect(updated.monotaxInvoiceLetter).toBe("B");
    expect((await getCompanySettings(testDb.db)).monotaxInvoiceLetter).toBe("B");

    const audit = await testDb.db.select().from(auditLog);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      userId: actor.userId,
      entity: "company",
      entityId: updated.id,
      action: "update",
      data: { changes: { monotaxInvoiceLetter: { from: "A", to: "B" } } },
    });
  });

  it("saving the same letter writes no audit row", async () => {
    await setMonotaxInvoiceLetter(testDb.db, { letter: "B" }, actor);
    expect(await testDb.db.select().from(auditLog)).toHaveLength(1);
  });
});
