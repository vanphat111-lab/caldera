import { sqliteTable, text, integer, uniqueIndex } from "drizzle-orm/sqlite-core";
import { calendarAccounts } from "./calendarAccounts.js";

export const syncState = sqliteTable(
  "sync_state",
  {
    id: text("id").primaryKey(),
    calendarAccountId: text("calendar_account_id")
      .notNull()
      .references(() => calendarAccounts.id, { onDelete: "cascade" }),
    providerCalendarId: text("provider_calendar_id").notNull(),
    syncToken: text("sync_token"),
    lastSyncAt: integer("last_sync_at", { mode: "timestamp_ms" }),
    nextSyncAt: integer("next_sync_at", { mode: "timestamp_ms" }),
    failedAttempts: integer("failed_attempts").notNull().default(0),
  },
  (t) => [
    uniqueIndex("sync_state_account_calendar_idx").on(
      t.calendarAccountId,
      t.providerCalendarId,
    ),
  ],
);
