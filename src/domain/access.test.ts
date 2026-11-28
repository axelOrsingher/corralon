import { describe, expect, it } from "vitest";

import {
  areaOfPath,
  areasForRole,
  canAccess,
  canAccessArea,
  decideRoute,
  homePathForRole,
} from "./access";
import { USER_ROLES } from "./types";

describe("areaOfPath", () => {
  it.each([
    ["/mostrador", "counter"],
    ["/mostrador/comprobantes/12", "counter"],
    ["/deposito", "warehouse"],
    ["/deposito/stock", "warehouse"],
    ["/admin", "admin"],
    ["/admin/articulos", "admin"],
    ["/Admin/Articulos", "admin"],
  ] as const)("%s belongs to %s", (pathname, area) => {
    expect(areaOfPath(pathname)).toBe(area);
  });

  it.each(["/", "/login", "/administracion", "/mostrador-viejo", "/otra/admin"])(
    "%s is outside every area",
    (pathname) => {
      expect(areaOfPath(pathname)).toBeNull();
    },
  );
});

describe("canAccess", () => {
  it("lets the admin into every area", () => {
    for (const pathname of ["/admin", "/admin/reportes", "/mostrador/nuevo", "/deposito/stock"]) {
      expect(canAccess("admin", pathname)).toBe(true);
    }
  });

  it("keeps the counter role inside /mostrador", () => {
    expect(canAccess("counter", "/mostrador")).toBe(true);
    expect(canAccess("counter", "/mostrador/clientes")).toBe(true);
    expect(canAccess("counter", "/deposito")).toBe(false);
    expect(canAccess("counter", "/deposito/stock")).toBe(false);
    expect(canAccess("counter", "/admin")).toBe(false);
    expect(canAccess("counter", "/admin/articulos")).toBe(false);
  });

  it("keeps the warehouse role inside /deposito", () => {
    expect(canAccess("warehouse", "/deposito")).toBe(true);
    expect(canAccess("warehouse", "/deposito/entregas")).toBe(true);
    expect(canAccess("warehouse", "/mostrador")).toBe(false);
    expect(canAccess("warehouse", "/mostrador/cuenta-corriente")).toBe(false);
    expect(canAccess("warehouse", "/admin/configuracion")).toBe(false);
  });

  it("is not fooled by letter case", () => {
    expect(canAccess("warehouse", "/ADMIN/articulos")).toBe(false);
    expect(canAccess("counter", "/Deposito")).toBe(false);
  });

  it("does not restrict by role the paths outside every area", () => {
    for (const role of USER_ROLES) {
      expect(canAccess(role, "/")).toBe(true);
    }
  });
});

describe("homePathForRole", () => {
  it("sends each role to its own area", () => {
    expect(homePathForRole("admin")).toBe("/admin");
    expect(homePathForRole("counter")).toBe("/mostrador");
    expect(homePathForRole("warehouse")).toBe("/deposito");
  });

  it("is always a path the role can access", () => {
    for (const role of USER_ROLES) {
      expect(areaOfPath(homePathForRole(role))).not.toBeNull();
      expect(canAccess(role, homePathForRole(role))).toBe(true);
    }
  });
});

describe("decideRoute", () => {
  const next = { type: "next" };
  const redirectTo = (to: string) => ({ type: "redirect", to });

  it("sends every request without a session to the login", () => {
    for (const pathname of ["/", "/mostrador", "/admin/articulos", "/deposito/stock", "/otra"]) {
      expect(decideRoute(null, pathname)).toEqual(redirectTo("/login"));
    }
  });

  it("lets the login page through without a session", () => {
    expect(decideRoute(null, "/login")).toEqual(next);
  });

  it("sends a logged-in user away from the login page, to their area", () => {
    expect(decideRoute({ role: "admin" }, "/login")).toEqual(redirectTo("/admin"));
    expect(decideRoute({ role: "counter" }, "/login")).toEqual(redirectTo("/mostrador"));
    expect(decideRoute({ role: "warehouse" }, "/login")).toEqual(redirectTo("/deposito"));
  });

  it("sends / to the user's area", () => {
    expect(decideRoute({ role: "admin" }, "/")).toEqual(redirectTo("/admin"));
    expect(decideRoute({ role: "counter" }, "/")).toEqual(redirectTo("/mostrador"));
    expect(decideRoute({ role: "warehouse" }, "/")).toEqual(redirectTo("/deposito"));
  });

  it("sends a role out of an area that is not its own", () => {
    expect(decideRoute({ role: "counter" }, "/admin/articulos")).toEqual(redirectTo("/mostrador"));
    expect(decideRoute({ role: "counter" }, "/deposito")).toEqual(redirectTo("/mostrador"));
    expect(decideRoute({ role: "warehouse" }, "/mostrador/nuevo")).toEqual(redirectTo("/deposito"));
    expect(decideRoute({ role: "warehouse" }, "/ADMIN")).toEqual(redirectTo("/deposito"));
  });

  it("lets each role into its own area", () => {
    expect(decideRoute({ role: "counter" }, "/mostrador/clientes")).toEqual(next);
    expect(decideRoute({ role: "warehouse" }, "/deposito/entregas")).toEqual(next);
  });

  it("lets the admin into every area", () => {
    for (const pathname of ["/admin", "/admin/reportes", "/mostrador/nuevo", "/deposito/stock"]) {
      expect(decideRoute({ role: "admin" }, pathname)).toEqual(next);
    }
  });

  it("lets a logged-in user reach paths outside every area (they end in a 404)", () => {
    expect(decideRoute({ role: "counter" }, "/no-existe")).toEqual(next);
  });
});

describe("areasForRole", () => {
  it("matches canAccessArea", () => {
    expect(areasForRole("admin")).toEqual(["admin", "counter", "warehouse"]);
    expect(areasForRole("counter")).toEqual(["counter"]);
    expect(canAccessArea("warehouse", "counter")).toBe(false);
    expect(canAccessArea("warehouse", "warehouse")).toBe(true);
  });
});
