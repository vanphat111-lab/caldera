import { sql } from "drizzle-orm";
import { sqliteTable, text, index, uniqueIndex, integer } from "drizzle-orm/sqlite-core";
import { applications } from "./applications.js";

export const apiKeys = sqliteTable(
  "api_keys",
  {
    id: text("id").primaryKey(),
    applicationId: text("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    keyHash: text("key_hash").notNull(), // sha256 hex of secret
    scopes: text("scopes", { mode: "json" }).$type<string[]>().notNull().default([]),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(sql`(unixepoch() * 1000)`),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("api_keys_application_idx").on(t.applicationId),
    uniqueIndex("api_keys_key_hash_idx").on(t.keyHash),
  ],
);
