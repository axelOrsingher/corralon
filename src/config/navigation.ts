import { AREA_PATHS, areasForRole, type Area } from "@/domain/access";
import type { UserRole } from "@/domain/types";
import type { TranslationKey } from "@/i18n/es";

/**
 * The navigation of the authenticated shell, in one place. To add a screen: create its page
 * under `src/app/(app)/<area>/...`, add its label to `nav.items` in `src/i18n/es.ts` and add
 * an item here. Every `href` must live under its section's area path (tested).
 */
export type NavItem = {
  href: string;
  labelKey: TranslationKey;
};

export type NavSection = {
  area: Area;
  /** Landing page of the area. */
  href: string;
  titleKey: TranslationKey;
  items: readonly NavItem[];
};

export const NAV_SECTIONS: readonly NavSection[] = [
  {
    area: "counter",
    href: AREA_PATHS.counter,
    titleKey: "roles.counter.title",
    items: [
      { href: "/mostrador/nuevo", labelKey: "nav.items.newDocument" },
      { href: "/mostrador/comprobantes", labelKey: "nav.items.documents" },
      { href: "/mostrador/clientes", labelKey: "nav.items.customers" },
      { href: "/mostrador/cuenta-corriente", labelKey: "nav.items.currentAccount" },
      { href: "/mostrador/acopios", labelKey: "nav.items.stockpiles" },
    ],
  },
  {
    area: "warehouse",
    href: AREA_PATHS.warehouse,
    titleKey: "roles.warehouse.title",
    items: [
      { href: "/deposito/entregas", labelKey: "nav.items.deliveries" },
      { href: "/deposito/stock", labelKey: "nav.items.stock" },
    ],
  },
  {
    area: "admin",
    href: AREA_PATHS.admin,
    titleKey: "roles.admin.title",
    items: [
      { href: "/admin/articulos", labelKey: "nav.items.articles" },
      { href: "/admin/importar", labelKey: "nav.items.import" },
      { href: "/admin/proveedores", labelKey: "nav.items.suppliers" },
      { href: "/admin/reportes", labelKey: "nav.items.reports" },
      { href: "/admin/configuracion", labelKey: "nav.items.settings" },
    ],
  },
];

/** Sections a role sees, in the order of `NAV_SECTIONS`. */
export function navSectionsForRole(role: UserRole): readonly NavSection[] {
  const areas: readonly Area[] = areasForRole(role);
  return NAV_SECTIONS.filter((section) => areas.includes(section.area));
}

export function navSectionForArea(area: Area): NavSection {
  const section = NAV_SECTIONS.find((candidate) => candidate.area === area);
  if (!section) throw new Error(`No navigation section for area ${area}`);
  return section;
}

/** True when `pathname` is the item's page or a page below it. */
export function isNavItemActive(href: string, pathname: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}
