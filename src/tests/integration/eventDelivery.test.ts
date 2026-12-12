import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ManagedEventChange } from "../../providers/types.js";

describe("SQLite event delivery", () => {
  const directory = mkdtempSync(join(tmpdir(), "caldera-delivery-"));
  const google = new Map<string, ManagedEventChange["event"]>();
  const apple = new Map<string, ManagedEventChange["event"]>();
  let loseAppleResponse = true;
  const writeGoogle = vi.fn(async (_context, _calendar, change: ManagedEventChange) => write(google, change));
  const writeApple = vi.fn(async (_context, _calendar, change: ManagedEventChange) => {
    const result = write(apple, change);
    if (loseAppleResponse) {
      loseAppleResponse = false;
      throw new Error("fixture: response lost after write");
    }
    return result;
  });

  function write(remote: typeof google, change: ManagedEventChange) {
    if (change.event) {
      remote.set(change.stableId, change.event);
      return change.stableId;
    }
    remote.delete(change.stableId);
    return null;
  }

  let app: FastifyInstance;
  let storage: typeof import("../../db/client.js");
  let worker: typeof import("../../workers/eventDelivery.js");

  async function start() {
    const { buildApp } = await import("../../app.js");
    const { getProvider, registerProvider } = await import("../../providers/registry.js");
    storage = await import("../../db/client.js");
    worker = await import("../../workers/eventDelivery.js");
    for (const [name, writeManagedEvent] of [["google", writeGoogle], ["apple", writeApple]] as const) {
      registerProvider({
        ...getProvider(name),
        getCalendar: async (context, id) => ({
          id, providerCalendarId: id, name: id, calendarAccountId: context.calendarAccountId,
          isPrimary: false, readOnly: id === "read-only",
        }),
        writeManagedEvent,
      });
    }
    app = await buildApp();
  }

  beforeAll(async () => {
    vi.stubEnv("DATABASE_PATH", join(directory, "caldera.sqlite"));
    vi.stubEnv("CALDERA_ENCRYPTION_KEY", "1".repeat(64));
    vi.stubEnv("STATE_HMAC_SECRET", "2".repeat(64));
    vi.stubEnv("PUBLIC_BASE_URL", "http://localhost:3000");
    vi.stubEnv("LOG_LEVEL", "error");
    await start();
  });

  afterAll(async () => {
    await app?.close();
    storage?.sqlite.close();
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  });

  it("persists a batch, backfills a new provider, retries one destination and applies deletes independently", async () => {
    const auth = await import("../../services/auth.js");
    const schema = await import("../../db/schema/index.js");
    const tenant = await auth.createApplication("UTH", "delivery@example.test");
    const an = await auth.resolveEndUser(tenant.applicationId, "an");
    const binh = await auth.resolveEndUser(tenant.applicationId, "binh");
    storage.db.insert(schema.calendarAccounts).values([
      { id: "google-an", endUserId: an, provider: "google" },
      { id: "apple-an", endUserId: an, provider: "apple" },
      { id: "google-binh", endUserId: binh, provider: "google" },
    ]).run();

    const headers = { authorization: `Bearer ${tenant.apiKeyPlaintext}`, "x-end-user-id": "an" };
    const destination = (accountId: string, calendarId = "school") => app.inject({
      method: "PUT", url: `/v1/sync/destinations/${accountId}`, headers, payload: { calendar_id: calendarId },
    });
    const event = {
      title: "Lịch học",
      start: { dateTime: "2026-12-21T07:00:00+07:00", timeZone: "Asia/Ho_Chi_Minh" },
      end: { dateTime: "2026-12-21T08:00:00+07:00", timeZone: "Asia/Ho_Chi_Minh" },
    };
    const submit = (id: string, change: object) => app.inject({
      method: "PUT", url: `/v1/sync/sources/uth/batches/${id}`, headers, payload: { changes: [change] },
    });
    const upsert = (version: number, title = event.title) => ({
      uid: "lesson", version, operation: "upsert", event: { ...event, title },
    });

    expect((await destination("google-binh")).statusCode).toBe(404);
    expect((await destination("google-an", "read-only")).statusCode).toBe(422);
    expect((await submit("first", upsert(1))).statusCode).toBe(202);
    expect((await destination("google-an")).statusCode).toBe(200);
    expect(writeGoogle).not.toHaveBeenCalled();

    await app.close();
    storage.sqlite.close();
    vi.resetModules();
    await start();
    expect((await destination("apple-an")).statusCode).toBe(200);
    expect((await submit("first", upsert(1))).json()).toEqual({ batch_id: "first", duplicate: true });
    expect((await submit("first", upsert(1, "Conflict"))).statusCode).toBe(409);
    expect((await submit("conflict", upsert(1, "Conflict"))).statusCode).toBe(409);

    await worker.dispatchEventDeliveries();
    expect(writeGoogle).toHaveBeenCalledTimes(1);
    expect(writeApple).toHaveBeenCalledTimes(1);
    expect(google.size).toBe(1);
    expect(apple.size).toBe(1);
    expect([...google.values()][0]?.start).toEqual({ dateTime: "2026-12-21T00:00:00.000Z", timeZone: "Asia/Ho_Chi_Minh" });
    storage.sqlite.prepare("UPDATE event_deliveries SET next_attempt_at = 0 WHERE last_error IS NOT NULL").run();
    await worker.dispatchEventDeliveries();
    expect(writeGoogle).toHaveBeenCalledTimes(1);
    expect(writeApple).toHaveBeenCalledTimes(2);
    expect(apple.size).toBe(1);

    expect((await submit("update", upsert(2, "Đổi lịch"))).statusCode).toBe(202);
    expect((await submit("late", upsert(1))).statusCode).toBe(202);
    await worker.dispatchEventDeliveries();
    expect([...apple.values()][0]?.title).toBe("Đổi lịch");
    expect([...google.values()][0]?.title).toBe("Đổi lịch");

    const previousId = [...google.keys()][0];
    expect((await submit("delete", { uid: "lesson", version: 3, operation: "delete" })).statusCode).toBe(202);
    await worker.dispatchEventDeliveries();
    expect(google.size).toBe(0);
    expect(apple.size).toBe(0);
    expect((await submit("restore", upsert(4))).statusCode).toBe(202);
    await worker.dispatchEventDeliveries();
    expect(google.size).toBe(1);
    expect([...google.keys()][0]).not.toBe(previousId);
    expect(apple.size).toBe(1);
  });

  it("stores a Moodle deadline without an end and still rejects an invalid explicit end", async () => {
    const { createApplication } = await import("../../services/auth.js");
    const tenant = await createApplication("Deadline fixture", "deadline@example.test");
    const start = { dateTime: "2026-12-21T23:58:00+07:00", timeZone: "Asia/Ho_Chi_Minh" };
    const event = { title: "Moodle deadline", start, color: "darkorange", transparency: "transparent" };
    const submit = (batchId: string, data: Record<string, unknown>) => app.inject({
      method: "PUT",
      url: `/v1/sync/sources/uth/batches/${batchId}`,
      headers: { authorization: `Bearer ${tenant.apiKeyPlaintext}`, "x-end-user-id": "student" },
      payload: { changes: [{ uid: "moodle:deadline", version: 1, operation: "upsert", event: data }] },
    });

    expect((await submit("deadline", event)).statusCode).toBe(202);
    expect((await submit("deadline", event)).json()).toEqual({ batch_id: "deadline", duplicate: true });
    const stored = storage.sqlite.prepare("SELECT event FROM source_events WHERE uid = ?")
      .get("moodle:deadline") as { event: string };
    expect(JSON.parse(stored.event)).not.toHaveProperty("end");
    expect((await submit("invalid", { ...event, end: start })).statusCode).toBe(400);
  });
});
