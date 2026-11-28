import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import { getDatabaseUrl } from "@/server/env";

import * as schema from "./schema";

type Database = ReturnType<typeof createDatabase>;

function createDatabase() {
  const pool = new Pool({ connectionString: getDatabaseUrl() });
  return drizzle(pool, { schema });
}

// Services should depend on `Db` from ./types (works for this, PGlite and transactions).
// Reuse one pool across hot reloads in development.
const globalForDb = globalThis as unknown as { corralonDb?: Database };

/** Lazily created so importing this module never opens a connection. */
export function getDb(): Database {
  globalForDb.corralonDb ??= createDatabase();
  return globalForDb.corralonDb;
}
