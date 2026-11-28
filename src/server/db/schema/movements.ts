import { sql } from "drizzle-orm";
import { check, index, integer, pgTable } from "drizzle-orm/pg-core";

import { articles } from "./catalog";
import { createdAt, id, money, quantity } from "./columns";
import { customers } from "./customers";
import { documents } from "./documents";
import { stockMovementReason } from "./enums";

// Movement tables are append-only: rows are inserted, never updated or deleted. A mistake is
// fixed with a compensating movement. The database enforces it: the trigger
// `<table>_append_only` (custom SQL at the end of migrations/0000_init.sql, Drizzle does not
// model triggers) raises an exception on UPDATE and DELETE (docs/DECISIONES.md, decision 27).
// Balances are read from the views in ./views.
// document_id is null for movements with no document behind them (opening balances, adjustments).

export const stockMovements = pgTable(
  "stock_movements",
  {
    id: id(),
    articleId: integer("article_id")
      .notNull()
      .references(() => articles.id),
    /** Positive = stock in, negative = stock out. Never zero. */
    quantity: quantity("quantity").notNull(),
    documentId: integer("document_id").references(() => documents.id),
    reason: stockMovementReason("reason").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("stock_movements_article_idx").on(t.articleId, t.createdAt),
    index("stock_movements_document_id_idx").on(t.documentId),
    check("stock_movements_quantity_not_zero", sql`${t.quantity} <> 0`),
  ],
);

export const accountMovements = pgTable(
  "account_movements",
  {
    id: id(),
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id),
    /**
     * Positive = debit (the customer owes more), negative = credit (payment, credit note).
     * Never zero.
     */
    amount: money("amount").notNull(),
    documentId: integer("document_id").references(() => documents.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("account_movements_customer_idx").on(t.customerId, t.createdAt),
    index("account_movements_document_id_idx").on(t.documentId),
    check("account_movements_amount_not_zero", sql`${t.amount} <> 0`),
  ],
);

export const stockpileMovements = pgTable(
  "stockpile_movements",
  {
    id: id(),
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id),
    articleId: integer("article_id")
      .notNull()
      .references(() => articles.id),
    /** Positive when a stockpile is invoiced, negative when it is delivered. Never zero. */
    quantity: quantity("quantity").notNull(),
    documentId: integer("document_id").references(() => documents.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("stockpile_movements_customer_article_idx").on(t.customerId, t.articleId),
    index("stockpile_movements_article_id_idx").on(t.articleId),
    index("stockpile_movements_document_id_idx").on(t.documentId),
    check("stockpile_movements_quantity_not_zero", sql`${t.quantity} <> 0`),
  ],
);
