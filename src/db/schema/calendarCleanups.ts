import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { endUsers } from "./endUsers.js";

export interface CredentialCleanup {
  account_id: string;
  provider: string;
  status: "revoked" | "already_revoked" | "manual_required" | "shared_grant_retained" | "no_credentials";
}

export const calendarCleanups = sqliteTable("calendar_cleanups", {
  endUserId: text("end_user_id").primaryKey().references(() => endUsers.id, { onDelete: "cascade" }),
  phase: text("phase", { enum: ["deleting", "revoking", "completed"] }).notNull(),
  requestedAt: integer("requested_at", { mode: "timestamp_ms" }).notNull(),
  completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" }),
  failure: text("failure"),
  credentials: text("credentials", { mode: "json" }).$type<CredentialCleanup[]>().notNull().default([]),
}, (t) => [index("calendar_cleanups_next_attempt_idx").on(t.nextAttemptAt)]);
