import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { env } from "../config/env.js";
import * as schema from "./schema/index.js";

if (env.DATABASE_PATH !== ":memory:") {
  mkdirSync(dirname(env.DATABASE_PATH), { recursive: true });
}

export const sqlite: Database.Database = new Database(env.DATABASE_PATH, { timeout: 5_000 });
sqlite.pragma("foreign_keys = ON");
sqlite.pragma("journal_mode = WAL");

export const db = drizzle(sqlite, { schema });

try {
  migrate(db, { migrationsFolder: fileURLToPath(new URL("../../src/db/migrations/", import.meta.url)) });
} catch (error) {
  sqlite.close();
  throw error;
}
