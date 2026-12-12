import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

describe("SQLite calendar storage", () => {
  const directory = mkdtempSync(join(tmpdir(), "caldera-test-"));
  const path = join(directory, "caldera.sqlite");
  let storage: typeof import("../../db/client.js");
  let schema: typeof import("../../db/schema/index.js");
  let auth: typeof import("../../services/auth.js");
  let calendars: typeof import("../../services/calendars.js");

  beforeAll(async () => {
    vi.stubEnv("DATABASE_PATH", path);
    vi.stubEnv("CALDERA_ENCRYPTION_KEY", "1".repeat(64));
    vi.stubEnv("STATE_HMAC_SECRET", "2".repeat(64));
    vi.stubEnv("PUBLIC_BASE_URL", "http://localhost:3000");
    storage = await import("../../db/client.js");
    schema = await import("../../db/schema/index.js");
    auth = await import("../../services/auth.js");
    calendars = await import("../../services/calendars.js");
  });

  afterAll(() => {
    storage?.sqlite.close();
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  });

  it("migrates the file and deletes only the user's calendars and cursors across accounts", async () => {
    const { db, sqlite } = storage;
    const firstApp = await auth.createApplication("UTH", "first@example.test");
    const otherApp = await auth.createApplication("Other", "other@example.test");
    const an = await auth.resolveEndUser(firstApp.applicationId, "an");
    const binh = await auth.resolveEndUser(firstApp.applicationId, "binh");
    const otherAn = await auth.resolveEndUser(otherApp.applicationId, "an");
    expect(new Set([an, binh, otherAn]).size).toBe(3);
    expect(await auth.resolveEndUser(firstApp.applicationId, "an")).toBe(an);

    db.insert(schema.calendarAccounts).values([
      { id: "an-google", endUserId: an, provider: "google", scopes: ["calendar.events"] },
      { id: "an-icloud", endUserId: an, provider: "apple" },
      { id: "binh-google", endUserId: binh, provider: "google" },
      { id: "other-an-google", endUserId: otherAn, provider: "google" },
    ]).run();
    const accounts = ["an-google", "an-icloud", "binh-google", "other-an-google"];
    const now = new Date();
    db.insert(schema.calendars).values(accounts.map((id) => ({
      id, calendarAccountId: id, providerCalendarId: "primary", isPrimary: true, raw: { name: "test" },
    }))).run();
    db.insert(schema.syncState).values([...accounts.map((id) => ({
      id, calendarAccountId: id, providerCalendarId: "primary", lastSyncAt: now,
    })), {
      id: "uncached", calendarAccountId: "an-icloud", providerCalendarId: "uncached", lastSyncAt: now,
    }]).run();

    expect(db.select().from(schema.calendarAccounts).get()?.createdAt).toBeInstanceOf(Date);
    expect(db.select().from(schema.calendars).get()).toMatchObject({ isPrimary: true, raw: { name: "test" } });
    expect(db.select().from(schema.syncState).get()?.lastSyncAt).toEqual(now);
    expect(sqlite.pragma("foreign_keys", { simple: true })).toBe(1);

    sqlite.exec(`CREATE TRIGGER reject_test_delete BEFORE DELETE ON calendars
      WHEN OLD.id = 'an-icloud' BEGIN SELECT RAISE(ABORT, 'test rollback'); END`);
    try {
      expect(() => calendars.deleteAllUserCalendars(firstApp.applicationId, "an")).toThrow("test rollback");
      expect(db.select().from(schema.calendars).all()).toHaveLength(4);
      expect(db.select().from(schema.syncState).all()).toHaveLength(5);
    } finally {
      sqlite.exec("DROP TRIGGER reject_test_delete");
    }

    expect(calendars.deleteAllUserCalendars(firstApp.applicationId, "an")).toBe(2);
    expect(calendars.deleteAllUserCalendars(firstApp.applicationId, "an")).toBe(0);
    const remaining = ["binh-google", "other-an-google"];
    expect(db.select().from(schema.calendars).all().map(({ id }) => id).sort()).toEqual(remaining);
    expect(db.select().from(schema.syncState).all().map(({ id }) => id).sort()).toEqual(remaining);
    expect(db.select().from(schema.calendarAccounts).all()).toHaveLength(4);
  });
});
