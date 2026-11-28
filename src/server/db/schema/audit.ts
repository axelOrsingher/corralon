import { index, integer, jsonb, pgTable, text } from "drizzle-orm/pg-core";

import { createdAt, id } from "./columns";
import { users } from "./company";

/** Append-only. Who created / voided / changed what. */
export const auditLog = pgTable(
  "audit_log",
  {
    id: id(),
    /** Null for actions taken by the system (e.g. an automatic CAE retry). */
    userId: integer("user_id").references(() => users.id),
    /** Table name of the affected row, e.g. "documents". */
    entity: text("entity").notNull(),
    entityId: integer("entity_id").notNull(),
    action: text("action").notNull(),
    data: jsonb("data"),
    createdAt: createdAt(),
  },
  (t) => [
    index("audit_log_entity_idx").on(t.entity, t.entityId),
    index("audit_log_user_id_idx").on(t.userId),
  ],
);
