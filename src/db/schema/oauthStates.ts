import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { endUsers } from "./endUsers.js";

export const oauthStates = sqliteTable(
  "oauth_states",
  {
    stateHash: text("state_hash").primaryKey(),
    endUserId: text("end_user_id")
      .notNull()
      .references(() => endUsers.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    codeVerifier: text("code_verifier").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("oauth_states_expires_at_idx").on(t.expiresAt)],
);
