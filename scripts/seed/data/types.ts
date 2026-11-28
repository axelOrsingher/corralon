import type { UserRole, VatCondition, VatRate } from "../../../src/domain";

/** Unit codes of docs/MODELO-DATOS.md. */
export type UnitCode = "u" | "bag" | "m3" | "m2" | "m" | "kg" | "bar" | "l";

export interface UnitSeed {
  code: UnitCode;
  /** Shown to the user (Spanish). */
  name: string;
}

export type SupplierKey = "materiales" | "canteras" | "aceros" | "sanitarios" | "pinturas";

export interface SupplierSeed {
  key: SupplierKey;
  legalName: string;
  /** Prefix of the codes this supplier uses for its articles (`articles.supplier_code`). */
  codePrefix: string;
  taxId: string;
  phone: string;
  email: string;
}

export type PriceListKey = "cash" | "account" | "wholesale";

export interface PriceListSeed {
  key: PriceListKey;
  name: string;
  /** Margin over cost, in percent ("35.00"). */
  margin: string;
}

/** One article: description as printed on the price list, unit and current cost without VAT. */
export type ArticleRow = readonly [description: string, unit: UnitCode, cost: string];

/**
 * Articles of one subcategory. The article code is `codePrefix` + the 3-digit position of the
 * row (CEM001, CEM002...): append new rows at the end so existing codes do not move.
 */
export interface ArticleGroup {
  category: string;
  subcategory: string;
  codePrefix: string;
  supplier: SupplierKey;
  /** Defaults to 21 %. */
  vatRate?: VatRate;
  rows: readonly ArticleRow[];
}

export type CustomerDoc = { type: "cuit"; number: string } | { type: "dni"; number: string };

export interface CustomerSeed {
  legalName: string;
  vatCondition: VatCondition;
  /** Null only for the generic "Consumidor Final". */
  doc: CustomerDoc | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  priceList: PriceListKey;
  /** Not enforced in Vuelta 1 (DECISIONES 16). */
  creditLimit?: string;
}

export interface UserSeed {
  name: string;
  email: string;
  role: UserRole;
}

/** A past increase of every cost of one supplier, as applied by a supplier price-list import. */
export interface SupplierIncreaseSeed {
  supplier: SupplierKey;
  daysAgo: number;
  /** Percent increase ("6.5"). */
  pct: string;
  fileName: string;
}
