import type { Db } from "../../src/server/db/types";

import { type MasterSeedOptions, type MasterSeedSummary, seedMasterData } from "./master";

export type SeedOptions = MasterSeedOptions;

export interface SeedSummary {
  master: MasterSeedSummary;
}

/**
 * Loads the whole demo into an empty, migrated database. Runs against any `Db` (the app's
 * Postgres from `pnpm db:seed`, PGlite in tests).
 *
 * T19 adds the operations seed (documents, payments, stockpiles, opening stock) here, after
 * the master data and through the real services.
 */
export async function seedDatabase(db: Db, options: SeedOptions = {}): Promise<SeedSummary> {
  const master = await seedMasterData(db, options);
  return { master };
}
