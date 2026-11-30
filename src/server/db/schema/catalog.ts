import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { clockedDefaultNow, createdAt, id, money, percentage } from "./columns";
import { users } from "./company";
import { priceChangeSource, priceListType } from "./enums";

export const suppliers = pgTable(
  "suppliers",
  {
    id: id(),
    legalName: text("legal_name").notNull(),
    taxId: text("tax_id"),
    phone: text("phone"),
    email: text("email"),
    createdAt: createdAt(),
  },
  (t) => [index("suppliers_tax_id_idx").on(t.taxId)],
);

export const categories = pgTable(
  "categories",
  {
    id: id(),
    name: text("name").notNull(),
    parentId: integer("parent_id").references((): AnyPgColumn => categories.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("categories_parent_id_idx").on(t.parentId),
    check("categories_parent_not_self", sql`${t.parentId} <> ${t.id}`),
  ],
);

export const units = pgTable(
  "units",
  {
    id: id(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("units_code_unique").on(t.code)],
);

export const articles = pgTable(
  "articles",
  {
    id: id(),
    code: text("code").notNull(),
    description: text("description").notNull(),
    categoryId: integer("category_id").references(() => categories.id),
    unitId: integer("unit_id")
      .notNull()
      .references(() => units.id),
    supplierId: integer("supplier_id").references(() => suppliers.id),
    supplierCode: text("supplier_code"),
    vatRate: percentage("vat_rate").notNull().default("21.00"),
    /** Cost without VAT. Every change must write a price_history row with price_list_id = null. */
    cost: money("cost").notNull().default("0.00"),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    // Case-insensitive: "cem001" and "CEM001" are the same article (DECISIONES 41).
    uniqueIndex("articles_code_lower_unique").on(sql`lower(${t.code})`),
    index("articles_category_id_idx").on(t.categoryId),
    index("articles_unit_id_idx").on(t.unitId),
    // Supplier price-list imports look articles up by (supplier, supplier code).
    index("articles_supplier_idx").on(t.supplierId, t.supplierCode),
  ],
);

export const priceLists = pgTable(
  "price_lists",
  {
    id: id(),
    name: text("name").notNull(),
    type: priceListType("type").notNull(),
    /** Only meaningful for `margin` lists. */
    defaultMargin: percentage("default_margin"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("price_lists_name_unique").on(t.name)],
);

/**
 * Prices without VAT. `prices` is historical: one row per (article, list, valid_from).
 * The current price of an article in a list is the row with the latest `valid_from` that is
 * not in the future (`valid_from <= now()`); a row with a future `valid_from` is a scheduled
 * price and is ignored until that moment (docs/DECISIONES.md, decision 26).
 */
export const prices = pgTable(
  "prices",
  {
    id: id(),
    articleId: integer("article_id")
      .notNull()
      .references(() => articles.id),
    priceListId: integer("price_list_id")
      .notNull()
      .references(() => priceLists.id),
    price: money("price").notNull(),
    validFrom: timestamp("valid_from", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("prices_article_list_valid_from_unique").on(
      t.articleId,
      t.priceListId,
      t.validFrom,
    ),
    index("prices_price_list_id_idx").on(t.priceListId),
  ],
);

/** Append-only log of cost and price changes. price_list_id = null means a cost change. */
export const priceHistory = pgTable(
  "price_history",
  {
    id: id(),
    articleId: integer("article_id")
      .notNull()
      .references(() => articles.id),
    priceListId: integer("price_list_id").references(() => priceLists.id),
    /** Null when the article had no previous price in that list. */
    oldPrice: money("old_price"),
    newPrice: money("new_price").notNull(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    source: priceChangeSource("source").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("price_history_article_idx").on(t.articleId, t.createdAt),
    index("price_history_price_list_id_idx").on(t.priceListId),
    index("price_history_user_id_idx").on(t.userId),
  ],
);

export const priceListImports = pgTable(
  "price_list_imports",
  {
    id: id(),
    supplierId: integer("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    fileName: text("file_name").notNull(),
    rowCount: integer("row_count").notNull(),
    appliedAt: clockedDefaultNow(timestamp("applied_at", { withTimezone: true })),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("price_list_imports_supplier_id_idx").on(t.supplierId),
    index("price_list_imports_user_id_idx").on(t.userId),
  ],
);
