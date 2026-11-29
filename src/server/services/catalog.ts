import { asc, eq } from "drizzle-orm";

import { DomainError } from "@/domain/errors";
import type { PriceListType } from "@/domain/types";
import { categories, priceLists, suppliers, units } from "@/server/db/schema";
import type { Db } from "@/server/db/types";

// Read-only lookups of the small catalog tables (price lists, categories, units, suppliers),
// shared by the article and pricing services and by the forms that need their options.

export interface PriceListInfo {
  id: number;
  name: string;
  type: PriceListType;
  /** Percent ("35.00"); null for `fixed` lists. */
  defaultMargin: string | null;
}

/** Every price list, in creation order (the first one is the default list). */
export async function listPriceLists(db: Db): Promise<PriceListInfo[]> {
  return db
    .select({
      id: priceLists.id,
      name: priceLists.name,
      type: priceLists.type,
      defaultMargin: priceLists.defaultMargin,
    })
    .from(priceLists)
    .orderBy(asc(priceLists.id));
}

export interface CategoryOption {
  id: number;
  parentId: number | null;
  name: string;
  /** Full path from the root, for selects: "Áridos › Arena". */
  label: string;
}

const CATEGORY_PATH_SEPARATOR = " › ";

/** Every category with its full path, sorted by that path (a parent comes before its children). */
export async function listCategories(db: Db): Promise<CategoryOption[]> {
  const rows = await db
    .select({ id: categories.id, parentId: categories.parentId, name: categories.name })
    .from(categories);
  const byId = new Map(rows.map((row) => [row.id, row]));

  const pathOf = (id: number): string => {
    const names: string[] = [];
    const seen = new Set<number>();
    let current = byId.get(id);
    // `seen` guards against a cycle in the data (the DB only forbids a self-parent).
    while (current !== undefined && !seen.has(current.id)) {
      seen.add(current.id);
      names.unshift(current.name);
      current = current.parentId === null ? undefined : byId.get(current.parentId);
    }
    return names.join(CATEGORY_PATH_SEPARATOR);
  };

  return rows
    .map((row) => ({ ...row, label: pathOf(row.id) }))
    .sort((a, b) => a.label.localeCompare(b.label, "es"));
}

/**
 * Ids of a category and all its subcategories, at any depth: filtering by "Áridos" also
 * matches the articles of "Áridos › Arena". Throws `category_not_found`.
 */
export async function categoryWithDescendantIds(db: Db, categoryId: number): Promise<number[]> {
  const rows = await db.select({ id: categories.id, parentId: categories.parentId }).from(categories);
  if (!rows.some((row) => row.id === categoryId)) {
    throw new DomainError("category_not_found");
  }
  const childrenOf = new Map<number, number[]>();
  for (const row of rows) {
    if (row.parentId === null) continue;
    childrenOf.set(row.parentId, [...(childrenOf.get(row.parentId) ?? []), row.id]);
  }
  const ids = new Set<number>([categoryId]);
  const pending = [categoryId];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    for (const child of childrenOf.get(current) ?? []) {
      if (!ids.has(child)) {
        ids.add(child);
        pending.push(child);
      }
    }
  }
  return [...ids];
}

export interface UnitOption {
  id: number;
  code: string;
  name: string;
}

export async function listUnits(db: Db): Promise<UnitOption[]> {
  return db
    .select({ id: units.id, code: units.code, name: units.name })
    .from(units)
    .orderBy(asc(units.name));
}

export interface SupplierOption {
  id: number;
  legalName: string;
}

/** Suppliers as select options (the suppliers screen has its own service). */
export async function listSupplierOptions(db: Db): Promise<SupplierOption[]> {
  return db
    .select({ id: suppliers.id, legalName: suppliers.legalName })
    .from(suppliers)
    .orderBy(asc(suppliers.legalName));
}

/** Throws `supplier_not_found` when the supplier does not exist. */
export async function assertSupplierExists(db: Db, supplierId: number): Promise<void> {
  const rows = await db
    .select({ id: suppliers.id })
    .from(suppliers)
    .where(eq(suppliers.id, supplierId));
  if (rows.length === 0) throw new DomainError("supplier_not_found");
}
