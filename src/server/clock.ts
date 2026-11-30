import { AsyncLocalStorage } from "node:async_hooks";

// Relative import: the schema (loaded by drizzle-kit without the `@/` alias) imports this file.
import { businessDate } from "../domain/dates";

/**
 * Optional simulated clock of the server (DECISIONES 85).
 *
 * The app always runs on the real clock: nothing in `src/` ever sets one. Only the operations
 * seed (`scripts/seed/operations.ts`) runs the real services inside `withClock(...)` to write two
 * months of history "as if" each day were today: the business date of new documents and
 * receipts (`serverToday`), the business date of fiscal sends (`fiscalContext`), and the
 * `created_at` of every row inserted through Drizzle (`clockedDefaultNow` in the schema), which
 * is what statements, kardex and stockpile history are ordered and dated by.
 *
 * The clock lives in an `AsyncLocalStorage`, so it only applies to the async work started inside
 * `withClock` (never to a concurrent request) and disappears when that work ends.
 */
const clockStorage = new AsyncLocalStorage<() => Date>();

/** Runs `work` with `clock` as "now" for the server code it calls. */
export function withClock<T>(clock: () => Date, work: () => Promise<T>): Promise<T> {
  return clockStorage.run(clock, work);
}

/** The simulated moment when running inside `withClock`, null on the real clock. */
export function simulatedNow(): Date | null {
  const clock = clockStorage.getStore();
  return clock === undefined ? null : clock();
}

/** Now: the simulated clock inside `withClock`, the real one otherwise. */
export function serverNow(): Date {
  return simulatedNow() ?? new Date();
}

/** Business date (Argentina) of `serverNow()`. */
export function serverToday(): string {
  return businessDate(serverNow());
}
