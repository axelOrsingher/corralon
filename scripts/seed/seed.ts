import type { InvoiceAuthorizer } from "../../src/server/arca/types";
import { withClock } from "../../src/server/clock";
import type { Db } from "../../src/server/db/types";

import { INITIAL_LOAD_DAYS_AGO } from "./data/company";
import { type MasterSeedOptions, type MasterSeedSummary, seedMasterData } from "./master";
import { type OperationsSeedSummary, seedOperations } from "./operations";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface SeedOptions extends MasterSeedOptions {
  /** Authorizer of the operations seed; default the ARCA mock with the database store. */
  authorizer?: InvoiceAuthorizer;
  /** Share of the random daily traffic of the operations seed (tests). Default 1. */
  scale?: number;
}

export interface SeedSummary {
  master: MasterSeedSummary;
  operations: OperationsSeedSummary;
}

/**
 * Loads the whole demo into an empty, migrated database. Runs against any `Db` (the app's
 * Postgres from `pnpm db:seed`, PGlite in tests): the master data (dated at the first load, 150
 * days back), then two months of operations through the real services (`seedOperations`).
 */
export async function seedDatabase(db: Db, options: SeedOptions = {}): Promise<SeedSummary> {
  const now = options.now ?? new Date();
  const firstLoad = new Date(now.getTime() - INITIAL_LOAD_DAYS_AGO * DAY_MS);
  const master = await withClock(
    () => firstLoad,
    () => seedMasterData(db, { now }),
  );
  const operations = await seedOperations(db, { now, authorizer: options.authorizer, scale: options.scale });
  return { master, operations };
}
