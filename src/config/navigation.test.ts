import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { AREAS, areaOfPath, canAccess } from "@/domain/access";
import { USER_ROLES } from "@/domain/types";
import { t } from "@/i18n/es";

import {
  isNavItemActive,
  NAV_SECTIONS,
  navSectionForArea,
  navSectionsForRole,
} from "./navigation";

const appDir = fileURLToPath(new URL("../app/(app)", import.meta.url));

describe("navigation config", () => {
  it("has one section per area", () => {
    expect(NAV_SECTIONS.map((section) => section.area).sort()).toEqual([...AREAS].sort());
    for (const area of AREAS) expect(navSectionForArea(area).area).toBe(area);
  });

  it("keeps every link inside its section's area, with a label and a page", () => {
    const hrefs = new Set<string>();
    for (const section of NAV_SECTIONS) {
      for (const { href, labelKey } of [
        { href: section.href, labelKey: section.titleKey },
        ...section.items,
      ]) {
        expect(areaOfPath(href), href).toBe(section.area);
        expect(t(labelKey)).not.toBe("");
        expect(existsSync(`${appDir}${href}/page.tsx`), `page for ${href}`).toBe(true);
        expect(hrefs.has(href), `duplicate ${href}`).toBe(false);
        hrefs.add(href);
      }
    }
  });
});

describe("navSectionsForRole", () => {
  it("shows the admin every section", () => {
    expect(navSectionsForRole("admin").map((section) => section.area)).toEqual([
      "counter",
      "warehouse",
      "admin",
    ]);
  });

  it("shows counter and warehouse only their own section", () => {
    expect(navSectionsForRole("counter").map((section) => section.area)).toEqual(["counter"]);
    expect(navSectionsForRole("warehouse").map((section) => section.area)).toEqual(["warehouse"]);
  });

  it("never offers a link the role cannot open", () => {
    for (const role of USER_ROLES) {
      for (const section of navSectionsForRole(role)) {
        for (const item of section.items) expect(canAccess(role, item.href)).toBe(true);
      }
    }
  });
});

describe("isNavItemActive", () => {
  it("matches the page and the pages below it, by whole segment", () => {
    expect(isNavItemActive("/mostrador/comprobantes", "/mostrador/comprobantes")).toBe(true);
    expect(isNavItemActive("/mostrador/comprobantes", "/mostrador/comprobantes/12")).toBe(true);
    expect(isNavItemActive("/deposito/stock", "/deposito/stock-viejo")).toBe(false);
    expect(isNavItemActive("/mostrador/nuevo", "/mostrador")).toBe(false);
  });
});
