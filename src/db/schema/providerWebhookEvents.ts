import { sql } from "drizzle-orm";
import { sqliteTable, text, uniqueIndex, integer } from "drizzle-orm/sqlite-core";

export const providerWebhookEvents = sqliteTable(
  "provider_webhook_events",
  {
    id: text("id").primaryKey(),
    provider: text("provider").notNull(),
    providerChannelId: text("provider_channel_id").notNull(),
    messageId: text("message_id"),
    receivedAt: integer("received_at", { mode: "timestamp_ms" }).notNull().default(sql`(unixepoch() * 1000)`),
    processedAt: integer("processed_at", { mode: "timestamp_ms" }),
    payload: text("payload", { mode: "json" }).$type<Record<string, unknown>>(),
  },
  (t) => [
    uniqueIndex("provider_webhook_events_dedup_idx").on(
      t.provider,
      t.providerChannelId,
      t.messageId,
    ),
  ],
);
