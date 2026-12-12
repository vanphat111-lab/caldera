import { sql } from "drizzle-orm";
import { sqliteTable, text, index, integer } from "drizzle-orm/sqlite-core";
import { applications } from "./applications.js";

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: text("id").primaryKey(),
    applicationId: text("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    endUserId: text("end_user_id"),
    actor: text("actor"),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    metadata: text("metadata", { mode: "json" }).$type<Record<string, unknown>>(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => [index("audit_log_application_created_idx").on(t.applicationId, t.createdAt)],
);
