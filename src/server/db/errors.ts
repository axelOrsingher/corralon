/** SQLSTATE of a unique violation. */
const UNIQUE_VIOLATION = "23505";

/** How deep to follow `cause`: Drizzle wraps the driver error once; a little slack on top. */
const MAX_CAUSE_DEPTH = 5;

/**
 * True when `error` is a Postgres unique violation **of `constraint`**, whichever driver
 * (node-postgres, PGlite) raised it and whether or not Drizzle wrapped it (it puts the driver
 * error in `cause`). A violation of any other unique index is false, so the caller rethrows
 * it instead of reporting the wrong conflict.
 */
export function isUniqueViolation(error: unknown, constraint: string): boolean {
  let current = error;
  for (let depth = 0; current instanceof Error && depth < MAX_CAUSE_DEPTH; depth += 1) {
    const { code, constraint: violated } = current as { code?: unknown; constraint?: unknown };
    if (code === UNIQUE_VIOLATION) return violated === constraint;
    current = current.cause;
  }
  return false;
}
