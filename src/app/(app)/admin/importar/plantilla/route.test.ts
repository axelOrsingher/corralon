import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { UserRole } from "@/domain/types";
import { createSessionToken } from "@/server/auth/session-token";

/**
 * The template download is admin only: `requireArea("admin")` runs before the template is
 * built. Next's request APIs are faked; the session check is the real one.
 */

const SECRET = "test-secret-for-the-template-route-0123456789";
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

const templates = vi.hoisted(() => ({ buildTemplate: vi.fn() }));
vi.mock("@/domain/import/templates", () => ({ buildTemplate: templates.buildTemplate }));

const { GET } = await import("./route");

function request(query: string): NextRequest {
  return { nextUrl: new URL(`http://localhost/admin/importar/plantilla?${query}`) } as NextRequest;
}

async function loginAs(role: UserRole) {
  sessionToken = await createSessionToken({ id: 7, name: "Prueba", role }, SECRET);
}

beforeEach(() => {
  process.env.SESSION_SECRET = SECRET;
  sessionToken = undefined;
  vi.clearAllMocks();
});

describe("template route", () => {
  it("redirects a counter user to /mostrador without building anything", async () => {
    await loginAs("counter");
    await expect(GET(request("tipo=articulos&formato=xlsx"))).rejects.toMatchObject({ url: "/mostrador" });
    expect(templates.buildTemplate).not.toHaveBeenCalled();
  });

  it("redirects a warehouse user and an anonymous visitor", async () => {
    await loginAs("warehouse");
    await expect(GET(request("tipo=articulos"))).rejects.toMatchObject({ url: "/deposito" });
    sessionToken = undefined;
    await expect(GET(request("tipo=articulos"))).rejects.toMatchObject({ url: "/login" });
    expect(templates.buildTemplate).not.toHaveBeenCalled();
  });

  it("serves the template to an admin", async () => {
    await loginAs("admin");
    templates.buildTemplate.mockResolvedValue({
      bytes: new Uint8Array([1, 2, 3]),
      fileName: "plantilla-articulos.csv",
      mimeType: "text/csv; charset=utf-8",
    });
    const response = await GET(request("tipo=articulos&formato=csv"));
    expect(response.status).toBe(200);
    expect(templates.buildTemplate).toHaveBeenCalledWith("articles", "csv");
  });
});
