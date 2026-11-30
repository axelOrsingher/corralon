import { and, asc, eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { UserRole } from "@/domain/types";
import { createInMemoryMockStore, createMockAuthorizer } from "@/server/arca/mock";
import { createSessionToken } from "@/server/auth/session-token";
import { articles, customers, users } from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";
import { issueInvoice } from "@/server/services/documents";

import { seedMasterData } from "../../../../../scripts/seed/master";

/**
 * The CSV routes of the reports are admin only (`requireArea("admin")` before reading
 * anything) and return Excel-friendly CSV. Next's request APIs are faked; the session check
 * and the services are the real ones, against PGlite.
 */

const SECRET = "test-secret-for-the-report-routes-0123456789";
let sessionToken: string | undefined;

class RedirectSignal extends Error {
  constructor(readonly url: string) {
    super(`redirect:${url}`);
  }
}

const holder = vi.hoisted(() => ({ db: undefined as unknown, getDbCalls: 0 }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "corralon_session" && sessionToken !== undefined ? { value: sessionToken } : undefined,
  }),
}));
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new RedirectSignal(url);
  },
}));
vi.mock("@/server/db/client", () => ({
  getDb: () => {
    holder.getDbCalls += 1;
    return holder.db;
  },
}));

const sales = await import("./ventas/csv/route");
const debtors = await import("./deudores/csv/route");

let testDb: TestDb;
const CUSTOMER_NAME = 'Corralón "El Ancla"; Hnos';

beforeAll(async () => {
  testDb = await createTestDb();
  holder.db = testDb.db;
  const db = testDb.db;
  await seedMasterData(db);
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
  const [article] = await db
    .select({ id: articles.id })
    .from(articles)
    .where(and(eq(articles.vatRate, "21.00"), eq(articles.active, true)))
    .orderBy(asc(articles.id))
    .limit(1);
  const [customer] = await db
    .insert(customers)
    .values({ legalName: CUSTOMER_NAME, vatCondition: "final_consumer", phone: "=1+2" })
    .returning({ id: customers.id });
  await issueInvoice(
    db,
    createMockAuthorizer({ store: createInMemoryMockStore() }),
    { customerId: customer!.id, items: [{ articleId: article!.id, quantity: "1.5", unitPrice: "1234.56" }], paymentTerm: "account" },
    { userId: admin!.id },
  );
}, 120_000);

afterAll(async () => {
  await testDb?.close();
});

function request(path: string): NextRequest {
  return { nextUrl: new URL(`http://localhost${path}`) } as NextRequest;
}

async function loginAs(role: UserRole) {
  sessionToken = await createSessionToken({ id: 1, name: "Prueba", role }, SECRET);
}

beforeEach(() => {
  process.env.SESSION_SECRET = SECRET;
  sessionToken = undefined;
  holder.getDbCalls = 0;
});

describe("report CSV routes: access", () => {
  it.each([
    ["counter", "/mostrador"],
    ["warehouse", "/deposito"],
  ] as const)("redirects a %s user to %s without reading the database", async (role, target) => {
    await loginAs(role);
    await expect(sales.GET(request("/admin/reportes/ventas/csv?tabla=dias"))).rejects.toMatchObject({ url: target });
    await expect(debtors.GET(request("/admin/reportes/deudores/csv"))).rejects.toMatchObject({ url: target });
    expect(holder.getDbCalls).toBe(0);
  });

  it("redirects an anonymous visitor to the login", async () => {
    await expect(sales.GET(request("/admin/reportes/ventas/csv?tabla=dias"))).rejects.toMatchObject({ url: "/login" });
    await expect(debtors.GET(request("/admin/reportes/deudores/csv"))).rejects.toMatchObject({ url: "/login" });
    expect(holder.getDbCalls).toBe(0);
  });
});

describe("report CSV routes: content", () => {
  it("404s an unknown table", async () => {
    await loginAs("admin");
    const response = await sales.GET(request("/admin/reportes/ventas/csv?tabla=nada"));
    expect(response.status).toBe(404);
  });

  it("serves sales by customer with ;, BOM, comma decimals, escaped names and the period in the name", async () => {
    await loginAs("admin");
    const response = await sales.GET(request("/admin/reportes/ventas/csv?tabla=clientes&periodo=hoy"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("Content-Disposition")).toMatch(
      /^attachment; filename="ventas-por-cliente_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // UTF-8 BOM
    const text = new TextDecoder().decode(bytes.slice(3));
    const [header, row] = text.split("\r\n");
    expect(header).toBe("Id cliente;Cliente;Neto;IVA;Total;Facturas;Notas de crédito;% del neto");
    // 1.5 × 1234.56 = 1851.84 net; VAT 388.89; total 2240.73.
    expect(row).toMatch(/^\d+;"Corralón ""El Ancla""; Hnos";1851,84;388,89;2240,73;1;0;100,00$/);
  });

  it("serves sales by article with 3-decimal quantities", async () => {
    await loginAs("admin");
    const response = await sales.GET(request("/admin/reportes/ventas/csv?tabla=articulos&periodo=hoy"));
    const [header, row] = (await response.text()).replace(/^﻿/, "").split("\r\n");
    expect(header).toBe("Código;Descripción;Unidad;Cantidad;Neto;% del neto");
    expect(row).toMatch(/;1,500;1851,84;100,00$/);
  });

  it("serves the debtors with the aging columns and formula-looking text neutralized", async () => {
    await loginAs("admin");
    const response = await debtors.GET(request("/admin/reportes/deudores/csv?tramo=0-30"));
    expect(response.headers.get("Content-Disposition")).toMatch(/filename="deudores_\d{4}-\d{2}-\d{2}\.csv"/);
    const [header, row, last] = (await response.text()).replace(/^﻿/, "").split("\r\n");
    expect(header).toBe(
      "Id cliente;Cliente;Teléfono;Saldo;Facturas impagas;Saldo a favor;Deuda sin comprobante;0–30 días;31–60 días;61–90 días;Más de 90 días;Fecha factura más vieja;Días factura más vieja;Último cobro",
    );
    expect(row).toMatch(
      /^\d+;"Corralón ""El Ancla""; Hnos";'=1\+2;2240,73;2240,73;0,00;0,00;2240,73;0,00;0,00;0,00;\d{2}\/\d{2}\/\d{4};0;$/,
    );
    expect(last).toBe("");
  });
});
