import { boolean, index, integer, pgTable, text } from "drizzle-orm/pg-core";

import { priceLists } from "./catalog";
import { createdAt, id, money } from "./columns";
import { customerDocType, vatCondition } from "./enums";

export const customers = pgTable(
  "customers",
  {
    id: id(),
    legalName: text("legal_name").notNull(),
    /** Null for a final consumer without identification. */
    docType: customerDocType("doc_type"),
    /** Digits only. */
    docNumber: text("doc_number"),
    vatCondition: vatCondition("vat_condition").notNull(),
    address: text("address"),
    phone: text("phone"),
    email: text("email"),
    /** Null = use the default price list. */
    priceListId: integer("price_list_id").references(() => priceLists.id),
    /** Null = no limit. Not enforced in Vuelta 1 (decision 16). */
    creditLimit: money("credit_limit"),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    index("customers_doc_number_idx").on(t.docNumber),
    index("customers_legal_name_idx").on(t.legalName),
    index("customers_price_list_id_idx").on(t.priceListId),
  ],
);
