import { eq, sql } from "drizzle-orm";
import { pgView } from "drizzle-orm/pg-core";

import { articles } from "./catalog";
import { customers } from "./customers";
import { accountMovements, stockMovements, stockpileMovements } from "./movements";

// Balances are never stored: these views sum the movement tables.

/** One row per article (0.000 when it has no movements). */
export const currentStock = pgView("current_stock").as((qb) =>
  qb
    .select({
      articleId: sql<number>`${articles.id}`.as("article_id"),
      quantity: sql<string>`coalesce(sum(${stockMovements.quantity}), 0)::numeric(18, 3)`.as(
        "quantity",
      ),
    })
    .from(articles)
    .leftJoin(stockMovements, eq(stockMovements.articleId, articles.id))
    .groupBy(articles.id),
);

/** One row per customer (0.00 when it has no movements). Positive = the customer owes. */
export const accountBalances = pgView("account_balances").as((qb) =>
  qb
    .select({
      customerId: sql<number>`${customers.id}`.as("customer_id"),
      balance: sql<string>`coalesce(sum(${accountMovements.amount}), 0)::numeric(18, 2)`.as(
        "balance",
      ),
    })
    .from(customers)
    .leftJoin(accountMovements, eq(accountMovements.customerId, customers.id))
    .groupBy(customers.id),
);

/**
 * One row per (customer, article) pair that has at least one stockpile movement. A pair that
 * was fully delivered stays with quantity 0.000; a pair with no movements has no row.
 */
export const pendingStockpile = pgView("pending_stockpile").as((qb) =>
  qb
    .select({
      customerId: stockpileMovements.customerId,
      articleId: stockpileMovements.articleId,
      quantity: sql<string>`sum(${stockpileMovements.quantity})::numeric(18, 3)`.as("quantity"),
    })
    .from(stockpileMovements)
    .groupBy(stockpileMovements.customerId, stockpileMovements.articleId),
);
