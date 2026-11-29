import { auditLog } from "@/server/db/schema";
import type { Db } from "@/server/db/types";

/** Who performs a write. Every service function that writes receives it as its last argument. */
export interface Actor {
  userId: number;
}

export interface AuditEntry {
  /** Table name of the affected row, e.g. "articles". */
  entity: string;
  entityId: number;
  /** "create", "update", or a more specific verb ("bulk_increase"). */
  action: string;
  /** JSON-serializable detail: the created values, or the fields that changed (from / to). */
  data?: Record<string, unknown>;
}

/**
 * Appends a row to `audit_log`. Call it with the open transaction of the write it describes,
 * so the audit row and the change are saved (or rolled back) together.
 */
export async function writeAudit(db: Db, actor: Actor, entry: AuditEntry): Promise<void> {
  await db.insert(auditLog).values({
    userId: actor.userId,
    entity: entry.entity,
    entityId: entry.entityId,
    action: entry.action,
    data: entry.data ?? null,
  });
}

export interface FieldChange {
  from: unknown;
  to: unknown;
}

/** The fields of `after` whose value differs from `before`, as `{ field: { from, to } }`. */
export function diffFields<T extends Record<string, unknown>>(
  before: T,
  after: T,
): Record<string, FieldChange> {
  const changes: Record<string, FieldChange> = {};
  for (const key of Object.keys(after)) {
    if (before[key] !== after[key]) {
      changes[key] = { from: before[key], to: after[key] };
    }
  }
  return changes;
}
