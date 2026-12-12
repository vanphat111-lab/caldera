import { sql } from "drizzle-orm";
import { sqliteTable, text, uniqueIndex, index, integer } from "drizzle-orm/sqlite-core";
import { applications } from "./applications.js";

export const endUsers = sqliteTable(
  "end_users",
  {
    id: text("id").primaryKey(),
    applicationId: text("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    email: text("email"),
    displayName: text("display_name"),
    metadata: text("metadata", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(sql`(unixepoch() * 1000)`),
  },
  (t) => [
    uniqueIndex("end_users_application_external_idx").on(t.applicationId, t.externalId),
    index("end_users_application_email_idx").on(t.applicationId, t.email),
  ],
);
