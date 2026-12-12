import { sql } from "drizzle-orm";
import { sqliteTable, text, integer, uniqueIndex, index } from "drizzle-orm/sqlite-core";
import { endUsers } from "./endUsers.js";

export const calendarAccounts = sqliteTable(
  "calendar_accounts",
  {
    id: text("id").primaryKey(),
    endUserId: text("end_user_id")
      .notNull()
      .references(() => endUsers.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(), // google|microsoft|apple|caldav_generic
    providerAccountId: text("provider_account_id"),
    email: text("email"),
    displayName: text("display_name"),
    accessTokenEnc: text("access_token_enc"), // AES-256-GCM base64
    refreshTokenEnc: text("refresh_token_enc"), // AES-256-GCM base64
    accessTokenExp: integer("access_token_exp", { mode: "timestamp_ms" }),
    scopes: text("scopes", { mode: "json" }).$type<string[]>().notNull().default([]),
    caldavServerUrl: text("caldav_server_url"),
    status: text("status").notNull().default("active"), // active|refresh_failed|revoked
    refreshFailCount: integer("refresh_fail_count").notNull().default(0),
    lastRefreshAt: integer("last_refresh_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(sql`(unixepoch() * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => [
    uniqueIndex("calendar_accounts_provider_account_idx").on(
      t.endUserId,
      t.provider,
      t.providerAccountId,
    ),
    index("calendar_accounts_status_exp_idx").on(t.status, t.accessTokenExp),
    index("calendar_accounts_provider_idx").on(t.provider),
  ],
);
