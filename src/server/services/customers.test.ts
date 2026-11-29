import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GENERIC_CUSTOMER_NAME } from "@/domain/customer";
import { DomainError, type DomainErrorCode } from "@/domain/errors";
import { cuitCheckDigit } from "@/domain/tax-id";
import { accountMovements, auditLog, customers, priceLists, users } from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";

import { listPriceLists } from "./catalog";
import {
  createCustomer,
  type CustomerInput,
  getCustomer,
  listCustomers,
  searchCustomers,
  updateCustomer,
} from "./customers";

let testDb: TestDb;
let actor: { userId: number };
let cashListId: number;
let wholesaleListId: number;
let genericId: number;

function cuit(prefix: string, body: string): string {
  const digit = cuitCheckDigit(`${prefix}${body}`);
  if (digit === null) throw new Error(`No check digit for ${prefix}${body}`);
  return `${prefix}${body}${digit}`;
}

const CUIT_SIERRAS = cuit("30", "71234567");
const CUIT_PEREZ = cuit("20", "25111222");

function input(overrides: Partial<CustomerInput> = {}): CustomerInput {
  return {
    legalName: "Cliente de prueba",
    vatCondition: "final_consumer",
    docType: null,
    docNumber: null,
    ...overrides,
  };
}

async function rejection(promise: Promise<unknown>): Promise<DomainError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainError) return error;
    throw error;
  }
  throw new Error("Expected a DomainError, but the call succeeded");
}

async function expectCode(promise: Promise<unknown>, code: DomainErrorCode): Promise<void> {
  expect((await rejection(promise)).code).toBe(code);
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
    .values({ name: "Ana", email: "ana@corralon.test", passwordHash: "x", role: "counter" })
    .returning();
  actor = { userId: user!.id };

  const lists = await db
    .insert(priceLists)
    .values([
      { name: "Contado", type: "margin", defaultMargin: "40.00" },
      { name: "Mayorista", type: "margin", defaultMargin: "25.00" },
    ])
    .returning();
  cashListId = lists[0]!.id;
  wholesaleListId = lists[1]!.id;

  genericId = (
    await createCustomer(
      db,
      input({ legalName: GENERIC_CUSTOMER_NAME, priceListId: cashListId }),
      actor,
    )
  ).id;
  await createCustomer(
    db,
    input({
      legalName: "Constructora Sierras del Tandil S.A.",
      vatCondition: "vat_registered",
      docType: "cuit",
      docNumber: CUIT_SIERRAS,
      phone: "0249 442-6130",
      priceListId: wholesaleListId,
    }),
    actor,
  );
  await createCustomer(
    db,
    input({
      legalName: "Pérez, Juan Carlos",
      vatCondition: "monotax",
      docType: "cuit",
      docNumber: CUIT_PEREZ,
      phone: "2494 55-1234",
    }),
    actor,
  );
  await createCustomer(
    db,
    input({ legalName: "Gómez, María", docType: "dni", docNumber: "30.111.222" }),
    actor,
  );
});

afterAll(async () => {
  await testDb.close();
});

describe("createCustomer", () => {
  it("stores the CUIT normalized (digits only) and trims the texts", async () => {
    const { id } = await createCustomer(
      testDb.db,
      input({
        legalName: "  Obras   Civiles Tandilia S.R.L. ",
        vatCondition: "vat_registered",
        docType: "cuit",
        docNumber: ` ${cuit("30", "70891234").replace(/^(\d{2})(\d{8})(\d)$/, "$1-$2-$3")} `,
        address: "  Av. España 872 ",
        phone: " ",
        email: " administracion@octandilia.example.com ",
      }),
      actor,
    );
    const [row] = await testDb.db.select().from(customers).where(eq(customers.id, id));
    expect(row).toMatchObject({
      legalName: "Obras Civiles Tandilia S.R.L.",
      docType: "cuit",
      docNumber: cuit("30", "70891234"),
      vatCondition: "vat_registered",
      address: "Av. España 872",
      phone: null,
      email: "administracion@octandilia.example.com",
      priceListId: null,
      creditLimit: null,
      active: true,
    });
  });

  it("writes an audit row with the user and the created values", async () => {
    const { id } = await createCustomer(
      testDb.db,
      input({ legalName: "Auditado", docType: "dni", docNumber: "28999111" }),
      actor,
    );
    const rows = await auditRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: actor.userId,
      entity: "customers",
      action: "create",
      data: { legalName: "Auditado", docType: "dni", docNumber: "28999111" },
    });
  });

  it.each(["vat_registered", "monotax", "vat_exempt"] as const)(
    "cannot save a %s customer with an invalid or missing CUIT",
    async (vatCondition) => {
      const before = await testDb.db.$count(customers);
      const wrongCheckDigit = `${cuit("30", "70000001").slice(0, 10)}${
        (Number(cuit("30", "70000001")[10]) + 1) % 10
      }`;

      await expectCode(
        createCustomer(
          testDb.db,
          input({ vatCondition, docType: "cuit", docNumber: wrongCheckDigit }),
          actor,
        ),
        "invalid_cuit",
      );
      await expectCode(
        createCustomer(
          testDb.db,
          input({ vatCondition, docType: "cuit", docNumber: "30-1234-5" }),
          actor,
        ),
        "invalid_cuit",
      );
      await expectCode(
        createCustomer(testDb.db, input({ vatCondition }), actor),
        "cuit_required",
      );
      await expectCode(
        createCustomer(
          testDb.db,
          input({ vatCondition, docType: "dni", docNumber: "30111333" }),
          actor,
        ),
        "cuit_required",
      );
      expect(await testDb.db.$count(customers)).toBe(before);
    },
  );

  it("cannot save a final consumer with an invalid CUIT or DNI", async () => {
    await expectCode(
      createCustomer(
        testDb.db,
        input({ docType: "cuit", docNumber: "20-11111111-1" }),
        actor,
      ),
      "invalid_cuit",
    );
    await expectCode(
      createCustomer(testDb.db, input({ docType: "dni", docNumber: "12" }), actor),
      "invalid_dni",
    );
  });

  it("validates name, email and price list", async () => {
    await expectCode(createCustomer(testDb.db, input({ legalName: "   " }), actor), "legal_name_required");
    await expectCode(createCustomer(testDb.db, input({ email: "no-es-un-mail" }), actor), "invalid_email");
    await expectCode(createCustomer(testDb.db, input({ priceListId: 9999 }), actor), "price_list_not_found");
  });

  it("blocks a document that another customer already has, naming that customer", async () => {
    const error = await rejection(
      createCustomer(
        testDb.db,
        input({
          legalName: "Otra razón social",
          vatCondition: "vat_registered",
          docType: "cuit",
          docNumber: CUIT_SIERRAS,
        }),
        actor,
      ),
    );
    expect(error.code).toBe("duplicate_doc_number");
    expect(error.params).toEqual({ name: "Constructora Sierras del Tandil S.A." });
  });

  it("allows any number of final consumers without a document, but only one generic", async () => {
    await createCustomer(testDb.db, input({ legalName: "Vecino sin documento 1" }), actor);
    await createCustomer(testDb.db, input({ legalName: "Vecino sin documento 2" }), actor);
    await expectCode(
      createCustomer(testDb.db, input({ legalName: " consumidor  final " }), actor),
      "generic_customer_name_reserved",
    );
  });
});

describe("updateCustomer", () => {
  it("updates the fields and audits only what changed", async () => {
    const { id } = await createCustomer(
      testDb.db,
      input({ legalName: "Ruiz, Laura", docType: "dni", docNumber: "27555666", phone: "111" }),
      actor,
    );
    const newCuit = cuit("27", "27555666");
    await updateCustomer(
      testDb.db,
      id,
      input({
        legalName: "Ruiz, Laura",
        vatCondition: "monotax",
        docType: "cuit",
        docNumber: newCuit,
        phone: "111",
        priceListId: wholesaleListId,
      }),
      actor,
    );

    expect(await getCustomer(testDb.db, id)).toMatchObject({
      vatCondition: "monotax",
      docType: "cuit",
      docNumber: newCuit,
      priceListId: wholesaleListId,
      priceListName: "Mayorista",
      active: true,
      isGeneric: false,
    });
    const rows = await auditRows(id);
    expect(rows.map((row) => row.action)).toEqual(["create", "update"]);
    expect(rows[1]?.data).toEqual({
      changes: {
        vatCondition: { from: "final_consumer", to: "monotax" },
        docType: { from: "dni", to: "cuit" },
        docNumber: { from: "27555666", to: newCuit },
        priceListId: { from: null, to: wholesaleListId },
      },
    });
  });

  it("does not write audit when nothing changed", async () => {
    const data = input({ legalName: "Sin cambios", docType: "dni", docNumber: "31222333" });
    const { id } = await createCustomer(testDb.db, data, actor);
    await updateCustomer(testDb.db, id, data, actor);
    expect(await auditRows(id)).toHaveLength(1);
  });

  it("cannot change to a condition that needs a CUIT without a valid one", async () => {
    const data = input({ legalName: "López, Ana", docType: "dni", docNumber: "32444555" });
    const { id } = await createCustomer(testDb.db, data, actor);

    await expectCode(
      updateCustomer(testDb.db, id, { ...data, vatCondition: "vat_registered" }, actor),
      "cuit_required",
    );
    await expectCode(
      updateCustomer(
        testDb.db,
        id,
        { ...data, vatCondition: "vat_registered", docType: "cuit", docNumber: "30-00000000-0" },
        actor,
      ),
      "invalid_cuit",
    );
    expect(await getCustomer(testDb.db, id)).toMatchObject({
      vatCondition: "final_consumer",
      docNumber: "32444555",
    });
    expect(await auditRows(id)).toHaveLength(1);
  });

  it("blocks changing the document to one another customer has", async () => {
    const data = input({ legalName: "Duplicador", docType: "dni", docNumber: "33666777" });
    const { id } = await createCustomer(testDb.db, data, actor);
    await expectCode(
      updateCustomer(testDb.db, id, { ...data, docNumber: "30111222" }, actor),
      "duplicate_doc_number",
    );
    // Saving it again with its own document is not a duplicate.
    await updateCustomer(testDb.db, id, { ...data, phone: "2494 000000" }, actor);
  });

  it("lets a customer imported with a repeated document be edited", async () => {
    const rows = await testDb.db
      .insert(customers)
      .values([
        { legalName: "Importado A", vatCondition: "final_consumer", docType: "dni", docNumber: "20999888" },
        { legalName: "Importado B", vatCondition: "final_consumer", docType: "dni", docNumber: "20999888" },
      ])
      .returning();
    await updateCustomer(
      testDb.db,
      rows[1]!.id,
      input({ legalName: "Importado B", docType: "dni", docNumber: "20999888", phone: "123456" }),
      actor,
    );
    expect((await getCustomer(testDb.db, rows[1]!.id))?.phone).toBe("123456");
  });

  it("deactivates and reactivates instead of deleting", async () => {
    const data = input({ legalName: "Para desactivar", docType: "dni", docNumber: "34111000" });
    const { id } = await createCustomer(testDb.db, data, actor);

    await updateCustomer(testDb.db, id, { ...data, active: false }, actor);
    expect((await getCustomer(testDb.db, id))?.active).toBe(false);
    // Omitting `active` keeps it as it is.
    await updateCustomer(testDb.db, id, { ...data, phone: "1" }, actor);
    expect((await getCustomer(testDb.db, id))?.active).toBe(false);

    await updateCustomer(testDb.db, id, { ...data, phone: "1", active: true }, actor);
    expect((await getCustomer(testDb.db, id))?.active).toBe(true);
  });

  it("fails for a customer that does not exist", async () => {
    await expectCode(updateCustomer(testDb.db, 999999, input(), actor), "customer_not_found");
  });

  it("protects the generic customer: no deactivation, same name, document and condition", async () => {
    const generic = input({ legalName: GENERIC_CUSTOMER_NAME, priceListId: cashListId });

    await expectCode(
      updateCustomer(testDb.db, genericId, { ...generic, active: false }, actor),
      "generic_customer_protected",
    );
    await expectCode(
      updateCustomer(testDb.db, genericId, { ...generic, legalName: "Otro nombre" }, actor),
      "generic_customer_protected",
    );
    await expectCode(
      updateCustomer(
        testDb.db,
        genericId,
        { ...generic, docType: "dni", docNumber: "35000111" },
        actor,
      ),
      "generic_customer_protected",
    );
    await expectCode(
      updateCustomer(
        testDb.db,
        genericId,
        { ...generic, vatCondition: "monotax", docType: "cuit", docNumber: cuit("20", "35000111") },
        actor,
      ),
      "generic_customer_protected",
    );

    // Its other fields can change.
    await updateCustomer(testDb.db, genericId, { ...generic, priceListId: wholesaleListId }, actor);
    expect(await getCustomer(testDb.db, genericId)).toMatchObject({
      legalName: GENERIC_CUSTOMER_NAME,
      vatCondition: "final_consumer",
      docNumber: null,
      active: true,
      isGeneric: true,
      priceListId: wholesaleListId,
    });
    await updateCustomer(testDb.db, genericId, generic, actor);
  });

  it("does not let another customer become a second generic", async () => {
    const data = input({ legalName: "Casi genérico" });
    const { id } = await createCustomer(testDb.db, data, actor);
    await expectCode(
      updateCustomer(testDb.db, id, { ...data, legalName: "CONSUMIDOR FINAL" }, actor),
      "generic_customer_name_reserved",
    );
  });
});

describe("searchCustomers", () => {
  const names = async (query: string, limit?: number, includeInactive = false) =>
    (await searchCustomers(testDb.db, query, limit, { includeInactive })).map(
      (customer) => customer.legalName,
    );

  it("finds by name ignoring case and accents, every word required", async () => {
    expect(await names("perez")).toEqual(["Pérez, Juan Carlos"]);
    expect(await names("JUAN pérez")).toEqual(["Pérez, Juan Carlos"]);
    expect(await names("gomez maria")).toEqual(["Gómez, María"]);
    expect(await names("perez maria")).toEqual([]);
  });

  it("finds by document number, with or without dashes and dots", async () => {
    expect(await names(CUIT_SIERRAS)).toEqual(["Constructora Sierras del Tandil S.A."]);
    expect(await names("30-71234567")).toEqual(["Constructora Sierras del Tandil S.A."]);
    expect(await names("30.111.222")).toEqual(["Gómez, María"]);
  });

  it("finds by phone ignoring spaces and dashes", async () => {
    expect(await names("4426130")).toEqual(["Constructora Sierras del Tandil S.A."]);
    expect(await names("442-6130")).toEqual(["Constructora Sierras del Tandil S.A."]);
    expect(await names("2494 551234")).toEqual(["Pérez, Juan Carlos"]);
  });

  it("finds a phone typed in another format: digits only, country code and 0 dropped", async () => {
    // Stored as "0249 442-6130" and "2494 55-1234".
    expect(await names("+54 249 442 6130")).toEqual(["Constructora Sierras del Tandil S.A."]);
    expect(await names("(0249) 442-6130")).toEqual(["Constructora Sierras del Tandil S.A."]);
    expect(await names("249 4426130")).toEqual(["Constructora Sierras del Tandil S.A."]);
    expect(await names("+54 9 2494 55 1234")).toEqual(["Pérez, Juan Carlos"]);
    expect(await names("+54 249 999 9999")).toEqual([]);
  });

  it("treats % and _ as plain text", async () => {
    expect(await names("%")).toEqual([]);
    expect(await names("_")).toEqual([]);
  });

  it("returns what the document editor needs, ordered by name and limited", async () => {
    const [first] = await searchCustomers(testDb.db, "sierras");
    expect(first).toEqual({
      id: expect.any(Number),
      legalName: "Constructora Sierras del Tandil S.A.",
      docType: "cuit",
      docNumber: CUIT_SIERRAS,
      vatCondition: "vat_registered",
      phone: "0249 442-6130",
      priceListId: wholesaleListId,
      active: true,
    });

    const firstThree = await names("", 3);
    expect(firstThree).toHaveLength(3);
    expect(firstThree).toEqual((await names("", 50)).slice(0, 3));
  });

  it("leaves inactive customers out unless asked", async () => {
    const data = input({ legalName: "Zeta Inactivo", docType: "dni", docNumber: "36000222" });
    await createCustomer(testDb.db, { ...data, active: false }, actor);
    expect(await names("zeta")).toEqual([]);
    expect(await names("zeta", 10, true)).toEqual(["Zeta Inactivo"]);
  });
});

describe("listCustomers", () => {
  it("shows the balance of the account_balances view (sum of movements)", async () => {
    const [sierras] = await searchCustomers(testDb.db, "sierras");
    await testDb.db.insert(accountMovements).values([
      { customerId: sierras!.id, amount: "150000.50" },
      { customerId: sierras!.id, amount: "-50000.25" },
    ]);

    const { rows } = await listCustomers(testDb.db, { query: "sierras tandil" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      legalName: "Constructora Sierras del Tandil S.A.",
      priceListName: "Mayorista",
      balance: "100000.25",
    });

    const { rows: perez } = await listCustomers(testDb.db, { query: "perez" });
    expect(perez[0]).toMatchObject({ balance: "0.00", priceListName: null });
    expect((await getCustomer(testDb.db, sierras!.id))?.balance).toBe("100000.25");
  });

  it("paginates and clamps the page", async () => {
    const all = await listCustomers(testDb.db, { status: "all", pageSize: 100 });
    expect(all.total).toBe(all.rows.length);
    expect(all.total).toBeGreaterThan(6);

    const first = await listCustomers(testDb.db, { status: "all", pageSize: 3, page: 1 });
    const second = await listCustomers(testDb.db, { status: "all", pageSize: 3, page: 2 });
    expect(first.pageCount).toBe(Math.ceil(all.total / 3));
    expect([...first.rows, ...second.rows].map((row) => row.id)).toEqual(
      all.rows.slice(0, 6).map((row) => row.id),
    );

    const beyond = await listCustomers(testDb.db, { status: "all", pageSize: 3, page: 999 });
    expect(beyond.page).toBe(first.pageCount);
    expect(beyond.rows.length).toBeGreaterThan(0);
  });

  it("filters by status", async () => {
    const active = await listCustomers(testDb.db, { pageSize: 100 });
    const inactive = await listCustomers(testDb.db, { status: "inactive", pageSize: 100 });
    const all = await listCustomers(testDb.db, { status: "all", pageSize: 100 });
    expect(active.rows.every((row) => row.active)).toBe(true);
    expect(inactive.rows.length).toBeGreaterThan(0);
    expect(inactive.rows.every((row) => !row.active)).toBe(true);
    expect(active.total + inactive.total).toBe(all.total);
  });
});

describe("listPriceLists (customer form options)", () => {
  it("returns the lists in creation order", async () => {
    const lists = await listPriceLists(testDb.db);
    expect(lists.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: cashListId, name: "Contado" },
      { id: wholesaleListId, name: "Mayorista" },
    ]);
  });

  it("getCustomer returns null for an unknown id", async () => {
    expect(await getCustomer(testDb.db, 999999)).toBeNull();
  });
});
