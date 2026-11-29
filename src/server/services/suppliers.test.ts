import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DomainError, type DomainErrorCode } from "@/domain/errors";
import { cuitCheckDigit } from "@/domain/tax-id";
import { articles, auditLog, suppliers, units, users } from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";

import {
  createSupplier,
  getSupplier,
  listSuppliers,
  type SupplierInput,
  updateSupplier,
} from "./suppliers";

let testDb: TestDb;
let actor: { userId: number };
let lomaId: number;
let acerosId: number;

function cuit(prefix: string, body: string): string {
  const digit = cuitCheckDigit(`${prefix}${body}`);
  if (digit === null) throw new Error(`No check digit for ${prefix}${body}`);
  return `${prefix}${body}${digit}`;
}

const CUIT_LOMA = cuit("30", "50053085");
const CUIT_ACEROS = cuit("33", "61234567");

function input(overrides: Partial<SupplierInput> = {}): SupplierInput {
  return { legalName: "Proveedor de prueba", ...overrides };
}

async function expectCode(promise: Promise<unknown>, code: DomainErrorCode): Promise<DomainError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainError) {
      expect(error.code).toBe(code);
      return error;
    }
    throw error;
  }
  throw new Error("Expected a DomainError, but the call succeeded");
}

async function auditRows(entityId: number) {
  return testDb.db
    .select()
    .from(auditLog)
    .where(eq(auditLog.entityId, entityId))
    .orderBy(asc(auditLog.id));
}

beforeAll(async () => {
  testDb = await createTestDb();
  const { db } = testDb;

  const [user] = await db
    .insert(users)
    .values({ name: "Admin", email: "admin@corralon.test", passwordHash: "x", role: "admin" })
    .returning();
  actor = { userId: user!.id };

  lomaId = (
    await createSupplier(
      db,
      input({
        legalName: "Cementos Loma Azul S.A.",
        taxId: `${CUIT_LOMA.slice(0, 2)}-${CUIT_LOMA.slice(2, 10)}-${CUIT_LOMA.slice(10)}`,
        phone: " 0249 444-1000 ",
        email: "ventas@lomaazul.example.com",
      }),
      actor,
    )
  ).id;
  acerosId = (
    await createSupplier(db, input({ legalName: "Aceros Tandil S.R.L.", taxId: CUIT_ACEROS }), actor)
  ).id;

  const [unit] = await db.insert(units).values({ code: "u", name: "Unidad" }).returning();
  await db.insert(articles).values([
    { code: "CEM001", description: "Cemento 50 kg", unitId: unit!.id, supplierId: lomaId },
    { code: "CEM002", description: "Cal 25 kg", unitId: unit!.id, supplierId: lomaId, active: false },
    { code: "VAR001", description: "Sin proveedor", unitId: unit!.id },
  ]);
});

afterAll(async () => {
  await testDb.close();
});

describe("createSupplier", () => {
  it("stores the CUIT normalized, trims texts and writes audit", async () => {
    expect(await getSupplier(testDb.db, lomaId)).toEqual({
      id: lomaId,
      legalName: "Cementos Loma Azul S.A.",
      taxId: CUIT_LOMA,
      phone: "0249 444-1000",
      email: "ventas@lomaazul.example.com",
    });
    const rows = await auditRows(lomaId);
    expect(rows.filter((row) => row.entity === "suppliers")).toHaveLength(1);
    expect(rows.find((row) => row.entity === "suppliers")).toMatchObject({
      userId: actor.userId,
      action: "create",
      data: { legalName: "Cementos Loma Azul S.A.", taxId: CUIT_LOMA },
    });
  });

  it("cannot save an invalid CUIT", async () => {
    const before = await testDb.db.$count(suppliers);
    await expectCode(
      createSupplier(testDb.db, input({ taxId: "30-50053085-0" }), actor),
      "invalid_cuit",
    );
    await expectCode(createSupplier(testDb.db, input({ taxId: "12345" }), actor), "invalid_cuit");
    await expectCode(
      createSupplier(testDb.db, input({ taxId: "treinta" }), actor),
      "invalid_cuit",
    );
    expect(await testDb.db.$count(suppliers)).toBe(before);
  });

  it("accepts a supplier without CUIT", async () => {
    const { id } = await createSupplier(testDb.db, input({ legalName: "Sin CUIT", taxId: " " }), actor);
    expect((await getSupplier(testDb.db, id))?.taxId).toBeNull();
  });

  it("validates name and email, and blocks a repeated CUIT", async () => {
    await expectCode(createSupplier(testDb.db, input({ legalName: " " }), actor), "legal_name_required");
    await expectCode(createSupplier(testDb.db, input({ email: "x@" }), actor), "invalid_email");
    const error = await expectCode(
      createSupplier(testDb.db, input({ taxId: CUIT_ACEROS }), actor),
      "duplicate_supplier_tax_id",
    );
    expect(error.params).toEqual({ name: "Aceros Tandil S.R.L." });
  });
});

describe("updateSupplier", () => {
  it("updates and audits the changed fields only", async () => {
    await updateSupplier(
      testDb.db,
      acerosId,
      input({ legalName: "Aceros Tandil S.R.L.", taxId: CUIT_ACEROS, phone: "0249 445-2000" }),
      actor,
    );
    expect((await getSupplier(testDb.db, acerosId))?.phone).toBe("0249 445-2000");

    const rows = (await auditRows(acerosId)).filter((row) => row.entity === "suppliers");
    expect(rows.map((row) => row.action)).toEqual(["create", "update"]);
    expect(rows[1]?.data).toEqual({ changes: { phone: { from: null, to: "0249 445-2000" } } });

    // Saving the same values again writes nothing.
    await updateSupplier(
      testDb.db,
      acerosId,
      input({ legalName: "Aceros Tandil S.R.L.", taxId: CUIT_ACEROS, phone: "0249 445-2000" }),
      actor,
    );
    expect((await auditRows(acerosId)).filter((row) => row.entity === "suppliers")).toHaveLength(2);
  });

  it("cannot save an invalid CUIT nor the CUIT of another supplier", async () => {
    await expectCode(
      updateSupplier(testDb.db, acerosId, input({ legalName: "Aceros", taxId: "33-61234567-0" }), actor),
      "invalid_cuit",
    );
    await expectCode(
      updateSupplier(testDb.db, acerosId, input({ legalName: "Aceros", taxId: CUIT_LOMA }), actor),
      "duplicate_supplier_tax_id",
    );
    expect(await getSupplier(testDb.db, acerosId)).toMatchObject({
      legalName: "Aceros Tandil S.R.L.",
      taxId: CUIT_ACEROS,
    });
  });

  it("fails for a supplier that does not exist", async () => {
    await expectCode(updateSupplier(testDb.db, 999999, input(), actor), "supplier_not_found");
  });
});

describe("listSuppliers", () => {
  it("lists by name with the number of articles of each supplier", async () => {
    const rows = await listSuppliers(testDb.db);
    expect(rows.map((row) => [row.legalName, row.articleCount])).toEqual([
      ["Aceros Tandil S.R.L.", 0],
      ["Cementos Loma Azul S.A.", 2],
      ["Sin CUIT", 0],
    ]);
  });

  it("searches by name (no accents needed) and by CUIT", async () => {
    const names = async (query: string) =>
      (await listSuppliers(testDb.db, query)).map((row) => row.legalName);
    expect(await names("loma AZUL")).toEqual(["Cementos Loma Azul S.A."]);
    expect(await names("33-61234567")).toEqual(["Aceros Tandil S.R.L."]);
    expect(await names(CUIT_LOMA)).toEqual(["Cementos Loma Azul S.A."]);
    expect(await names("no existe")).toEqual([]);
  });
});
