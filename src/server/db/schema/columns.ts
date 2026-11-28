import { integer, numeric, timestamp } from "drizzle-orm/pg-core";

// Shared column builders so every table uses the same types (docs/MODELO-DATOS.md).
// numeric columns are read and written as strings: never convert them to JS numbers.

export const id = () => integer("id").primaryKey().generatedAlwaysAsIdentity();

export const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

/** Money: numeric(14,2). */
export const money = (name: string) => numeric(name, { precision: 14, scale: 2 });

/** Quantities: numeric(14,3). */
export const quantity = (name: string) => numeric(name, { precision: 14, scale: 3 });

/** Percentages (VAT rate, margin, discount): numeric(6,2). */
export const percentage = (name: string) => numeric(name, { precision: 6, scale: 2 });
