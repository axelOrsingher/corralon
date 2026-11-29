import { asc, eq, inArray } from "drizzle-orm";

import { DomainError } from "@/domain/errors";
import { toDecimal, toMoneyString, toQuantityString } from "@/domain/money";
import { calculateItemTotals } from "@/domain/totals";
import { articles, customers, priceLists } from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { getCurrentPrices } from "../pricing";

/** Same limit as an article description (DECISIONES 42). */
export const ITEM_DESCRIPTION_MAX_LENGTH = 200;

/** An item as the counter types it. Numbers are canonical decimal strings ("12.5"). */
export interface DocumentItemDraft {
  /**
   * `document_items.id` of a line of the draft being edited. Required (and the only way to
   * refer to a line) when editing a draft made from another document (`updateDraft`): there
   * only the quantity of existing lines may change. Ignored elsewhere.
   */
  itemId?: number;
  articleId: number;
  /** Greater than zero, up to 3 decimals. */
  quantity: string;
  /**
   * Unit price without VAT, up to 2 decimals. When omitted, the current price of the article in
   * the customer's price list. Giving it overrides the list price (allowed for every user in
   * Vuelta 1 and recorded in the audit row, DECISIONES 49).
   */
  unitPrice?: string;
  /** 0 to 100, up to 2 decimals. Defaults to 0. */
  discountPct?: string;
  /** Defaults to the article description. */
  description?: string;
}

/** Where the unit price of an item came from (recorded in the audit row). */
export type PriceSource = "list" | "manual" | "origin";

/**
 * An item ready to be stored: description, unit and VAT rate are snapshots of the article at
 * the time of the document; numbers are in their column format.
 */
export interface ResolvedItem {
  articleId: number;
  description: string;
  /** numeric(14,3) */
  quantity: string;
  unitId: number;
  /** numeric(14,2), without VAT. */
  unitPrice: string;
  /** numeric(6,2) */
  discountPct: string;
  /** numeric(6,2), e.g. "21.00". */
  vatRate: string;
  priceSource: PriceSource;
  /** Current price in the customer's list when the item was priced, null when there was none. */
  listPrice: string | null;
  /** Item of the origin document it was copied from; null for typed items. */
  originItemId: number | null;
}

export interface CustomerForDocument {
  id: number;
  legalName: string;
  vatCondition: (typeof customers.$inferSelect)["vatCondition"];
  priceListId: number | null;
  active: boolean;
}

export interface PriceListRef {
  id: number;
  name: string;
}

/** Throws `customer_not_found`; with `requireActive`, also `customer_inactive`. */
export async function loadCustomer(
  tx: Db,
  customerId: number,
  { requireActive }: { requireActive: boolean },
): Promise<CustomerForDocument> {
  const [customer] = await tx
    .select({
      id: customers.id,
      legalName: customers.legalName,
      vatCondition: customers.vatCondition,
      priceListId: customers.priceListId,
      active: customers.active,
    })
    .from(customers)
    .where(eq(customers.id, customerId))
    .limit(1);
  if (customer === undefined) throw new DomainError("customer_not_found");
  if (requireActive && !customer.active) {
    throw new DomainError("customer_inactive", { name: customer.legalName });
  }
  return customer;
}

/**
 * The price list a customer buys with: its own, or the default one when it has none
 * (`customers.price_list_id` null). The default list is the one with the lowest id, the first
 * one loaded (Contado in the seed), until the company can choose it (DECISIONES 49).
 */
export async function customerPriceList(
  tx: Db,
  customer: Pick<CustomerForDocument, "priceListId">,
): Promise<PriceListRef> {
  const [list] = await tx
    .select({ id: priceLists.id, name: priceLists.name })
    .from(priceLists)
    .where(customer.priceListId === null ? undefined : eq(priceLists.id, customer.priceListId))
    .orderBy(asc(priceLists.id))
    .limit(1);
  if (list === undefined) throw new DomainError("price_list_not_found");
  return list;
}

function itemDescription(typed: string | undefined, articleDescription: string): string {
  const description = typed?.trim() || articleDescription;
  if (description.length > ITEM_DESCRIPTION_MAX_LENGTH) {
    throw new DomainError("article_description_too_long", { max: ITEM_DESCRIPTION_MAX_LENGTH });
  }
  return description;
}

/**
 * Validates the typed items and turns them into stored items for a customer: active articles
 * only, price from the customer's list unless given, snapshots of description / unit / VAT
 * rate. Throws the first invalid item's error (`article_not_found`, `article_inactive`,
 * `article_without_price`, `invalid_quantity`, `invalid_unit_price`, `invalid_discount`...).
 */
export async function resolveItems(
  tx: Db,
  customer: Pick<CustomerForDocument, "priceListId">,
  drafts: readonly DocumentItemDraft[],
): Promise<ResolvedItem[]> {
  const ids = [...new Set(drafts.map((draft) => draft.articleId))];
  const rows =
    ids.length === 0
      ? []
      : await tx
          .select({
            id: articles.id,
            code: articles.code,
            description: articles.description,
            unitId: articles.unitId,
            vatRate: articles.vatRate,
            active: articles.active,
          })
          .from(articles)
          .where(inArray(articles.id, ids));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const list = await customerPriceList(tx, customer);
  const currentPrices = await getCurrentPrices(tx, ids);

  return drafts.map((draft) => {
    const article = byId.get(draft.articleId);
    if (article === undefined) throw new DomainError("article_not_found");
    if (!article.active) throw new DomainError("article_inactive", { code: article.code });

    const listPrice = currentPrices.get(article.id)?.get(list.id) ?? null;
    const manual = draft.unitPrice !== undefined && draft.unitPrice.trim() !== "";
    const unitPrice = manual ? draft.unitPrice!.trim() : listPrice;
    if (unitPrice === null || unitPrice === undefined) {
      throw new DomainError("article_without_price", { code: article.code, list: list.name });
    }
    const discountPct = draft.discountPct?.trim() || "0";

    // Validates quantity, price and discount exactly as they will be stored (DECISIONES 33).
    calculateItemTotals({
      quantity: draft.quantity,
      unitPrice,
      discountPct,
      vatRate: article.vatRate,
    });

    return {
      articleId: article.id,
      description: itemDescription(draft.description, article.description),
      quantity: toQuantityString(draft.quantity),
      unitId: article.unitId,
      unitPrice: toMoneyString(unitPrice),
      discountPct: toMoneyString(toDecimal(discountPct)),
      vatRate: article.vatRate,
      // A typed price equal to the list price is not an override.
      priceSource: manual && (listPrice === null || !toDecimal(unitPrice).equals(listPrice))
        ? "manual"
        : "list",
      listPrice,
      originItemId: null,
    };
  });
}
