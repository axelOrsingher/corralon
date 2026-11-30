import { sql } from "drizzle-orm";
import { boolean, date, integer, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";

import { createdAt, id } from "./columns";
import { monotaxInvoiceLetter, userRole, vatCondition } from "./enums";

export const company = pgTable("company", {
  id: id(),
  legalName: text("legal_name").notNull(),
  /** CUIT, digits only. */
  taxId: text("tax_id").notNull(),
  vatCondition: vatCondition("vat_condition").notNull(),
  arcaPointOfSale: integer("arca_point_of_sale").notNull(),
  /** Reference to the ARCA certificate on the server (never the certificate itself). */
  certRef: text("cert_ref"),
  monotaxInvoiceLetter: monotaxInvoiceLetter("monotax_invoice_letter").notNull().default("A"),
  /** Fiscal address printed on invoices ("Domicilio comercial"). */
  address: text("address"),
  /** Gross income tax number ("Ingresos Brutos"), printed on invoices. */
  grossIncomeNumber: text("gross_income_number"),
  /** "Inicio de actividades", printed on invoices. */
  activityStartDate: date("activity_start_date", { mode: "string" }),
  createdAt: createdAt(),
});

export const users = pgTable(
  "users",
  {
    id: id(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: userRole("role").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
  },
  // Case-insensitive: "Ana@x.com" and "ana@x.com" are the same login.
  (t) => [uniqueIndex("users_email_unique").on(sql`lower(${t.email})`)],
);
