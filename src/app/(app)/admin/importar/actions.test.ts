import { beforeEach, describe, expect, it, vi } from "vitest";

import { DomainError } from "@/domain/errors";
import type { UserRole } from "@/domain/types";
import { t } from "@/i18n/es";
import { createSessionToken } from "@/server/auth/session-token";

/**
 * The importer's server actions run `requireArea("admin")` before anything else: a counter or
 * warehouse session is redirected to its own area, and no file is read and no database call
 * is made. Next's request APIs are replaced by fakes; the session check itself is the real one.
 */

const SECRET = "test-secret-for-the-importer-actions-0123456789";
let sessionToken: string | undefined;

class RedirectSignal extends Error {
  constructor(readonly url: string) {
    super(`redirect:${url}`);
  }
}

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
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const services = vi.hoisted(() => ({
  inspectImportFile: vi.fn(),
  previewImport: vi.fn(),
  applyImport: vi.fn(),
  getDb: vi.fn(),
}));
vi.mock("@/server/services/imports", () => ({
  inspectImportFile: services.inspectImportFile,
  previewImport: services.previewImport,
  applyImport: services.applyImport,
}));
vi.mock("@/server/db/client", () => ({ getDb: services.getDb }));

const { applyImportAction, inspectImportAction, previewImportAction } = await import("./actions");

async function loginAs(role: UserRole) {
  sessionToken = await createSessionToken({ id: 7, name: "Prueba", role }, SECRET);
}

function form(): FormData {
  const data = new FormData();
  data.set("file", new File(["Código;Costo\nA1;10\n"], "lista.csv", { type: "text/csv" }));
  data.set(
    "params",
    JSON.stringify({
      kind: "supplier_price_list",
      mapping: { supplier_code: 0, cost: 1 },
      costsIncludeVat: false,
      supplierId: 1,
      fingerprint: "a".repeat(64),
    }),
  );
  return data;
}

const ACTIONS = [
  ["inspectImportAction", inspectImportAction],
  ["previewImportAction", previewImportAction],
  ["applyImportAction", applyImportAction],
] as const;

beforeEach(() => {
  process.env.SESSION_SECRET = SECRET;
  sessionToken = undefined;
  vi.clearAllMocks();
});

describe("importer actions: authorization", () => {
  it.each(ACTIONS)("%s redirects a counter user to /mostrador without touching anything", async (_, action) => {
    await loginAs("counter");
    await expect(action(form())).rejects.toMatchObject({ url: "/mostrador" });
    expect(services.inspectImportFile).not.toHaveBeenCalled();
    expect(services.previewImport).not.toHaveBeenCalled();
    expect(services.applyImport).not.toHaveBeenCalled();
    expect(services.getDb).not.toHaveBeenCalled();
  });

  it.each(ACTIONS)("%s redirects a warehouse user and an anonymous visitor", async (_, action) => {
    await loginAs("warehouse");
    await expect(action(form())).rejects.toMatchObject({ url: "/deposito" });
    sessionToken = undefined;
    await expect(action(form())).rejects.toMatchObject({ url: "/login" });
    expect(services.applyImport).not.toHaveBeenCalled();
  });

  it("marks only a stale preview as stale; other domain errors keep their own message", async () => {
    await loginAs("admin");
    services.applyImport.mockRejectedValueOnce(new DomainError("import_preview_stale"));
    const stale = await applyImportAction(form());
    expect(stale).toMatchObject({ ok: false, stale: true, error: t("domainErrors.import_preview_stale") });

    services.applyImport.mockRejectedValueOnce(new DomainError("article_code_taken", { code: "IMP-1" }));
    const taken = await applyImportAction(form());
    expect(taken).toEqual({
      ok: false,
      error: t("domainErrors.article_code_taken", { code: "IMP-1" }),
    });
  });

  it("passes the opening-balance override to the service", async () => {
    await loginAs("admin");
    services.applyImport.mockResolvedValue({
      kind: "opening_stock",
      summary: { unchanged: 0, unmatched: 0 },
      applied: 1,
      skipped: 0,
      historyRows: 0,
      movements: 1,
      supplierId: null,
    });
    const data = form();
    data.set(
      "params",
      JSON.stringify({
        kind: "opening_stock",
        mapping: { code: 0, quantity: 1 },
        fingerprint: "a".repeat(64),
        replaceWithOperations: true,
      }),
    );
    expect((await applyImportAction(data)).ok).toBe(true);
    expect(services.applyImport.mock.calls[0]![1].options).toMatchObject({
      replaceBalancesWithOperations: true,
    });
  });

  it("lets an admin through to the service", async () => {
    await loginAs("admin");
    services.inspectImportFile.mockResolvedValue({ format: "csv", columns: [] });
    const result = await inspectImportAction(form());
    expect(result.ok).toBe(true);
    expect(services.inspectImportFile).toHaveBeenCalledOnce();
  });
});
