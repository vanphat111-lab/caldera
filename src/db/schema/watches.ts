import { sql } from "drizzle-orm";
import { sqliteTable, text, uniqueIndex, index, integer } from "drizzle-orm/sqlite-core";
import { calendarAccounts } from "./calendarAccounts.js";

export const watches = sqliteTable(
  "watches",
  {
    id: text("id").primaryKey(),
    calendarAccountId: text("calendar_account_id")
      .notNull()
      .references(() => calendarAccounts.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    providerChannelId: text("provider_channel_id").notNull(),
    providerResourceId: text("provider_resource_id"),
    // secret used as x-goog-channel-token (Google) and clientState (MS) — fixes Daily bug
    secret: text("secret").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    renewedAt: integer("renewed_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => [
    uniqueIndex("watches_channel_id_idx").on(t.providerChannelId),
    index("watches_expires_at_idx").on(t.expiresAt),
  ],
);
