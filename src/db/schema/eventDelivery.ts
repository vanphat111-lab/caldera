import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { SourceEventInput } from "../../providers/types.js";
import { calendarAccounts } from "./calendarAccounts.js";
import { endUsers } from "./endUsers.js";

export const calendarDestinations = sqliteTable("calendar_destinations", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull().references(() => calendarAccounts.id, { onDelete: "cascade" }),
  calendarId: text("calendar_id").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
}, (t) => [
  uniqueIndex("calendar_destinations_account_calendar_idx").on(t.accountId, t.calendarId),
  uniqueIndex("calendar_destinations_active_account_idx").on(t.accountId).where(sql`${t.enabled} = 1`),
]);

export const sourceEvents = sqliteTable("source_events", {
  id: text("id").primaryKey(),
  endUserId: text("end_user_id").notNull().references(() => endUsers.id, { onDelete: "cascade" }),
  source: text("source").notNull(),
  uid: text("uid").notNull(),
  version: integer("version").notNull(),
  event: text("event", { mode: "json" }).$type<SourceEventInput>(),
}, (t) => [
  uniqueIndex("source_events_user_source_uid_idx").on(t.endUserId, t.source, t.uid),
]);

export const receivedEventBatches = sqliteTable("received_event_batches", {
  endUserId: text("end_user_id").notNull().references(() => endUsers.id, { onDelete: "cascade" }),
  source: text("source").notNull(),
  batchId: text("batch_id").notNull(),
  hash: text("hash").notNull(),
  receivedAt: integer("received_at", { mode: "timestamp_ms" }).notNull(),
}, (t) => [primaryKey({ columns: [t.endUserId, t.source, t.batchId] })]);

export const eventDeliveries = sqliteTable("event_deliveries", {
  destinationId: text("destination_id").notNull().references(() => calendarDestinations.id, { onDelete: "cascade" }),
  sourceEventId: text("source_event_id").notNull().references(() => sourceEvents.id, { onDelete: "cascade" }),
  providerEventId: text("provider_event_id"),
  generation: integer("generation").notNull().default(0),
  appliedVersion: integer("applied_version"),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" }),
  leaseId: text("lease_id"),
  leaseUntil: integer("lease_until", { mode: "timestamp_ms" }),
  lastError: text("last_error"),
  cleanupDeleted: integer("cleanup_deleted", { mode: "boolean" }).notNull().default(false),
}, (t) => [
  primaryKey({ columns: [t.destinationId, t.sourceEventId] }),
  index("event_deliveries_next_attempt_idx").on(t.nextAttemptAt),
  index("event_deliveries_source_idx").on(t.sourceEventId),
]);
