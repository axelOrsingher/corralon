import { sql } from "drizzle-orm";
import { integer, numeric, type PgTimestampBuilderInitial, timestamp } from "drizzle-orm/pg-core";

import { simulatedNow } from "../../clock";

// Shared column builders so every table uses the same types (docs/MODELO-DATOS.md).
// numeric columns are read and written as strings: never convert them to JS numbers.

export const id = () => integer("id").primaryKey().generatedAlwaysAsIdentity();

/**
 * `timestamp with time zone not null default now()`. An insert that leaves it out writes the
 * database default (`DEFAULT`, i.e. `now()`) exactly as before, unless it runs inside the seed's
 * simulated clock (`withClock`, src/server/clock.ts, DECISIONES 85): then it writes that moment.
 */
export function clockedDefaultNow<TName extends string>(column: PgTimestampBuilderInitial<TName>) {
  return column
    .notNull()
    .defaultNow()
    .$defaultFn(() => simulatedNow() ?? sql`default`);
}

export const createdAt = () => clockedDefaultNow(timestamp("created_at", { withTimezone: true }));

/** Money: numeric(14,2). */
export const money = (name: string) => numeric(name, { precision: 14, scale: 2 });

/** Quantities: numeric(14,3). */
export const quantity = (name: string) => numeric(name, { precision: 14, scale: 3 });

/** Percentages (VAT rate, margin, discount): numeric(6,2). */
export const percentage = (name: string) => numeric(name, { precision: 6, scale: 2 });
