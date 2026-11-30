import { date, integer, pgTable, primaryKey, text } from "drizzle-orm/pg-core";

import { createdAt, money } from "./columns";

// ARCA's side of the world for the MOCK authorizer (demo): what ARCA would know, kept apart from
// our `documents` on purpose (docs/ARCA.md, "Mock"). Nothing in the app reads these tables
// except the DB-backed `MockAuthorizerStore` (src/server/services/arca-mock-store.ts). With the
// real authorizer they stay empty.

/** Per (point of sale, ARCA voucher type): last authorized number and its issue date. */
export const arcaMockSequences = pgTable(
  "arca_mock_sequences",
  {
    pointOfSale: integer("point_of_sale").notNull(),
    voucherType: integer("voucher_type").notNull(),
    lastNumber: integer("last_number").notNull().default(0),
    lastIssueDate: date("last_issue_date", { mode: "string" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.pointOfSale, t.voucherType] })],
);

/** Every voucher the mock "ARCA" authorized (what `FECompConsultar` would answer). */
export const arcaMockVouchers = pgTable(
  "arca_mock_vouchers",
  {
    pointOfSale: integer("point_of_sale").notNull(),
    voucherType: integer("voucher_type").notNull(),
    number: integer("number").notNull(),
    issueDate: date("issue_date", { mode: "string" }).notNull(),
    customerDocType: integer("customer_doc_type").notNull(),
    customerDocNumber: text("customer_doc_number").notNull(),
    total: money("total").notNull(),
    netTaxed: money("net_taxed").notNull(),
    vat: money("vat").notNull(),
    cae: text("cae").notNull(),
    caeDueDate: date("cae_due_date", { mode: "string" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.pointOfSale, t.voucherType, t.number] })],
);
