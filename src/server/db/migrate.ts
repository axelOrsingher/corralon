import { fileURLToPath } from "node:url";

import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

/** Absolute path of the migrations folder, independent of the current working directory. */
export const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));

/** Applies every pending migration. Used by `pnpm db:migrate` and `pnpm db:reset`. */
export async function runMigrations(
  db: NodePgDatabase<Record<string, unknown>>,
): Promise<void> {
  await migrate(db, { migrationsFolder });
}
