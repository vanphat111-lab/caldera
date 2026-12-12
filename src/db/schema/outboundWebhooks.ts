import { sql } from "drizzle-orm";
import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import { applications } from "./applications.js";
import { endUsers } from "./endUsers.js";

export const outboundWebhooks = sqliteTable(
  "outbound_webhooks",
  {
    id: text("id").primaryKey(),
    applicationId: text("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    endUserId: text("end_user_id").references(() => endUsers.id, { onDelete: "cascade" }),
    targetUrl: text("target_url").notNull(),
    eventTypes: text("event_types", { mode: "json" }).$type<string[]>().notNull(),
    secret: text("secret").notNull(),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(sql`(unixepoch() * 1000)`),
    lastSuccessAt: integer("last_success_at", { mode: "timestamp_ms" }),
    failCount: integer("fail_count").notNull().default(0),
  },
  (t) => [index("outbound_webhooks_application_idx").on(t.applicationId)],
);
