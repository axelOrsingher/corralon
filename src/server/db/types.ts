import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT, PgTransaction } from "drizzle-orm/pg-core";

import type * as schema from "./schema";

export type Schema = typeof schema;

/**
 * Driver-independent database handle. Services take a `Db` so they run unchanged against the
 * app's node-postgres connection, the PGlite database used in tests, and an open transaction.
 */
export type Db = PgDatabase<PgQueryResultHKT, Schema, ExtractTablesWithRelations<Schema>>;

/** The handle received inside `db.transaction(async (tx) => ...)`. A `Tx` is also a `Db`. */
export type Tx = PgTransaction<PgQueryResultHKT, Schema, ExtractTablesWithRelations<Schema>>;
