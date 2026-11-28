import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

import { migrationsFolder } from "./migrate";
import * as schema from "./schema";
import type { Db } from "./types";

export type TestDb = {
  /** Same type the services receive in the app. */
  db: Db;
  /** Raw PGlite handle, for assertions that need plain SQL. */
  client: PGlite;
  close: () => Promise<void>;
};

/**
 * Test-only. Creates an empty in-memory Postgres (PGlite) and applies the same migrations
 * the app uses. Each call returns an isolated database; call `close()` when done.
 */
export async function createTestDb(): Promise<TestDb> {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder });
  return { db, client, close: () => client.close() };
}
