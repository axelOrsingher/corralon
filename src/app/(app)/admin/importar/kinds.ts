import type { ImportKind, TemplateFormat } from "@/domain/import";

/** Base path of the importer screen. */
export const IMPORT_PATH = "/admin/importar";

/** Slugs of the template download links: URLs stay in Spanish (DECISIONES 2). */
const SLUGS: Record<ImportKind, string> = {
  articles: "articulos",
  supplier_price_list: "lista-proveedor",
  customers: "clientes",
  opening_account_balances: "saldos-cuenta-corriente",
  opening_stock: "stock-inicial",
  opening_stockpile: "acopios-pendientes",
};

export function kindFromSlug(slug: string | null): ImportKind | null {
  const found = Object.entries(SLUGS).find(([, candidate]) => candidate === slug);
  return found === undefined ? null : (found[0] as ImportKind);
}

export function templateHref(kind: ImportKind, format: TemplateFormat): string {
  return `${IMPORT_PATH}/plantilla?tipo=${SLUGS[kind]}&formato=${format}`;
}
