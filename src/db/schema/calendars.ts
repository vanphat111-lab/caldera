import { sql } from "drizzle-orm";
import { sqliteTable, text, uniqueIndex, integer } from "drizzle-orm/sqlite-core";
import { calendarAccounts } from "./calendarAccounts.js";

export const calendars = sqliteTable(
  "calendars",
  {
    id: text("id").primaryKey(),
    calendarAccountId: text("calendar_account_id")
      .notNull()
      .references(() => calendarAccounts.id, { onDelete: "cascade" }),
    providerCalendarId: text("provider_calendar_id").notNull(),
    name: text("name"),
    color: text("color"),
    isPrimary: integer("is_primary", { mode: "boolean" }).notNull().default(false),
    readOnly: integer("read_only", { mode: "boolean" }).notNull().default(false),
    timezone: text("timezone"),
    raw: text("raw", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
    etag: text("etag"),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => [
    uniqueIndex("calendars_account_provider_idx").on(
      t.calendarAccountId,
      t.providerCalendarId,
    ),
  ],
);
