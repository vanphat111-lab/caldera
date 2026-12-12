import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { ManagedEventChange } from "../../providers/types.js";

const directory = mkdtempSync(join(tmpdir(), "caldera-cleanup-"));
const remote = new Map<string, string>();
let blockApple = true;
const stopWatch = vi.fn(async () => {});
const revoke = vi.fn<typeof fetch>();
let app: FastifyInstance;
let storage: typeof import("../../db/client.js");
let accounts: typeof import("../../services/accounts.js");
let runCleanup: typeof import("../../services/calendarCleanup.js").processCalendarCleanups;
let dispatch: typeof import("../../workers/eventDelivery.js").dispatchEventDeliveries;

async function start() {
  const { buildApp } = await import("../../app.js");
  const { registerProvider, getProvider } = await import("../../providers/registry.js");
  const { CalendarProviderError } = await import("../../providers/errors.js");
  storage = await import("../../db/client.js");
  accounts = await import("../../services/accounts.js");
  ({ processCalendarCleanups: runCleanup } = await import("../../services/calendarCleanup.js"));
  ({ dispatchEventDeliveries: dispatch } = await import("../../workers/eventDelivery.js"));
  for (const name of ["google", "apple", "microsoft"] as const) {
    registerProvider({
      ...getProvider(name),
      getCalendar: async (context, id) => ({
        id, providerCalendarId: id, calendarAccountId: context.calendarAccountId,
        name: id, isPrimary: false, readOnly: false, writeAccess: "granted",
      }),
      unsubscribeWatch: stopWatch,
      writeManagedEvent: async (context, calendarId, change: ManagedEventChange) => {
        if (change.event) {
          remote.set(change.stableId, calendarId);
          return change.stableId;
        }
        if (name === "apple" && blockApple) throw new CalendarProviderError("fixture", name, 401);
        expect(context.accessToken).toBeTruthy();
        remote.delete(change.stableId);
        return null;
      },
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
  vi.stubGlobal("fetch", revoke);
  await start();
});

afterAll(async () => {
  await app?.close();
  storage?.sqlite.close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(directory, { recursive: true, force: true });
});

it("cleans active and paused destinations, resumes after a restart, and revokes Google only after deleting events and watches", async () => {
  const { createApplication, resolveEndUser } = await import("../../services/auth.js");
  const { calendars, syncState, watches } = await import("../../db/schema/index.js");
  const appKey = await createApplication("UTH cleanup", "cleanup@example.test");
  const user = await resolveEndUser(appKey.applicationId, "student");
  const otherUser = await resolveEndUser(appKey.applicationId, "other");
  const connect = (endUserId: string, provider: "apple" | "google" | "microsoft", key: string) =>
    accounts.saveConnectedAccount(endUserId, {
      provider, providerAccountId: key, accessToken: `${key}-access`, refreshToken: `${key}-refresh`, scopes: [],
    });
  const google = connect(user, "google", "unique-google");
  const sharedGoogle = connect(user, "google", "shared-google");
  const apple = connect(user, "apple", "apple");
  const microsoft = connect(user, "microsoft", "microsoft");
  const other = connect(otherUser, "google", "shared-google");
  storage.db.insert(calendars).values({ id: "cache", calendarAccountId: google, providerCalendarId: "google" }).run();
  storage.db.insert(syncState).values({ id: "cursor", calendarAccountId: google, providerCalendarId: "google" }).run();
  storage.db.insert(watches).values({
    id: "watch", calendarAccountId: microsoft, provider: "microsoft", providerChannelId: "channel",
    secret: "fixture", expiresAt: new Date(Date.now() + 60_000),
  }).run();

  const headers = { authorization: `Bearer ${appKey.apiKeyPlaintext}`, "x-end-user-id": "student" };
  const otherHeaders = { ...headers, "x-end-user-id": "other" };
  const remove = () => app.inject({ method: "DELETE", url: "/v1/sync/calendars", headers });
  const read = (requestHeaders = headers) => app.inject({ url: "/v1/sync/calendars/cleanup", headers: requestHeaders });
  const select = (id: string, calendar: string, requestHeaders = headers) => app.inject({
    method: "PUT", url: `/v1/sync/destinations/${id}`, headers: requestHeaders, payload: { calendar_id: calendar },
  });
  const submit = (batch: string, requestHeaders = headers) => app.inject({
    method: "PUT", url: `/v1/sync/sources/uth/batches/${batch}`, headers: requestHeaders,
    payload: { changes: [{ uid: "lesson", version: 1, operation: "upsert", event: {
      title: "Lesson", start: { date: "2027-01-10" },
    } }] },
  });
  expect((await read()).json()).toEqual({ status: "idle" });
  for (const [id, calendar] of [[google, "google"], [sharedGoogle, "shared"], [apple, "apple"], [microsoft, "outlook"]] as const) {
    expect((await select(id, calendar)).statusCode).toBe(200);
  }
  expect((await select(other, "other", otherHeaders)).statusCode).toBe(200);
  expect((await submit("first")).statusCode).toBe(202);
  expect((await submit("first", otherHeaders)).statusCode).toBe(202);
  await dispatch();
  expect((await select(google, "google-second")).statusCode).toBe(200);
  await dispatch();
  remote.set("personal-event", "apple");
  expect((await app.inject({ method: "DELETE", url: `/v1/accounts/${google}`, headers })).statusCode).toBe(409);

  const accepted = await remove();
  expect(accepted.statusCode).toBe(202);
  expect(accepted.headers.location).toBe("/v1/sync/calendars/cleanup");
  expect(accepted.json()).toMatchObject({ status: "deleting", pending_events: 5 });
  expect((await submit("new")).statusCode).toBe(409);
  expect((await submit("first")).json()).toMatchObject({ duplicate: true });
  expect((await select(google, "more")).statusCode).toBe(409);
  await runCleanup();
  await dispatch();
  await runCleanup();
  expect((await read()).json()).toMatchObject({
    status: "deleting", pending_events: 1, failed_events: 1,
    blocked_accounts: [{ account_id: apple, provider: "apple", error: "provider_401" }],
  });
  expect((await read(otherHeaders)).json()).toEqual({ status: "idle" });
  expect(revoke).not.toHaveBeenCalled();
  expect(stopWatch).not.toHaveBeenCalled();
  expect(await accounts.buildProviderContext(google, user)).toHaveProperty("accessToken", "unique-google-access");

  await app.close();
  storage.sqlite.close();
  vi.resetModules();
  await start();

  blockApple = false;
  expect(connect(user, "apple", "apple")).toBe(apple);
  await dispatch();
  revoke.mockImplementationOnce(async (input, options) => {
    expect(input).toBe("https://oauth2.googleapis.com/revoke");
    expect(options?.method).toBe("POST");
    expect((options?.body as URLSearchParams).get("token")).toBe("unique-google-refresh");
    expect([...remote.values()].sort()).toEqual(["apple", "other"]);
    expect(remote.has("personal-event")).toBe(true);
    expect(stopWatch).toHaveBeenCalledTimes(1);
    return new Response(null, { status: 503 });
  }).mockResolvedValueOnce(Response.json({ error: "invalid_token" }, { status: 400 }))
    .mockImplementationOnce(async (_input, options) => {
      expect((options?.body as URLSearchParams).get("token")).toBe("unique-google-access");
      return new Response(null, { status: 200 });
    });

  await runCleanup();
  expect((await read()).json()).toMatchObject({ status: "revoking", last_error: "credential_cleanup_503" });
  expect((await remove()).statusCode).toBe(202);
  await runCleanup();
  expect(revoke).toHaveBeenCalledTimes(3);
  expect((await read()).json()).toMatchObject({ status: "completed", completed_at: expect.any(String), credentials: expect.arrayContaining([
    { account_id: google, provider: "google", status: "revoked" },
    { account_id: sharedGoogle, provider: "google", status: "shared_grant_retained" },
    { account_id: microsoft, provider: "microsoft", status: "manual_required" },
    { account_id: apple, provider: "apple", status: "manual_required" },
  ]) });
  expect(await accounts.listAccounts(user)).toEqual([]);
  expect(await accounts.buildProviderContext(other, otherUser)).toHaveProperty("accessToken", "shared-google-access");
  expect(storage.sqlite.prepare("SELECT 1 FROM source_events WHERE end_user_id = ?").get(user)).toBeUndefined();
  expect(storage.sqlite.prepare("SELECT 1 FROM source_events WHERE end_user_id = ?").get(otherUser)).toBeDefined();
  for (const table of ["calendars", "sync_state", "watches"]) {
    expect(storage.sqlite.prepare(`SELECT count(*) AS count FROM ${table}`).get()).toEqual({ count: 0 });
  }
  expect((await remove()).statusCode).toBe(200);
  expect((await submit("first")).json()).toMatchObject({ duplicate: true });
});

it("waits for a claimed write before deleting the event it creates", async () => {
  const { getProvider, registerProvider } = await import("../../providers/registry.js");
  const { createApplication, resolveEndUser } = await import("../../services/auth.js");
  const key = await createApplication("Concurrent cleanup", "race@example.test");
  const user = await resolveEndUser(key.applicationId, "race");
  const accountId = accounts.saveConnectedAccount(user, {
    provider: "apple", providerAccountId: "race", accessToken: "race-password", scopes: [],
  });
  const headers = { authorization: `Bearer ${key.apiKeyPlaintext}`, "x-end-user-id": "race" };
  const apple = getProvider("apple");
  const writing = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const deletions: string[] = [];
  registerProvider({
    ...apple,
    writeManagedEvent: async (_context, calendarId, change) => {
      if (change.event) {
        writing.resolve();
        await resume.promise;
        remote.set(change.stableId, calendarId);
        return change.stableId;
      }
      expect(remote.delete(change.stableId)).toBe(true);
      deletions.push(change.stableId);
      return null;
    },
  });
  let delivery: Promise<void> | undefined;
  try {
    expect((await app.inject({ method: "PUT", url: `/v1/sync/destinations/${accountId}`, headers,
      payload: { calendar_id: "in-flight" } })).statusCode).toBe(200);
    expect((await app.inject({ method: "PUT", url: "/v1/sync/sources/uth/batches/race", headers,
      payload: { changes: [{ uid: "race", version: 1, operation: "upsert", event: {
        title: "Race fixture", start: { date: "2027-01-10" },
      } }] } })).statusCode).toBe(202);
    delivery = dispatch();
    await writing.promise;
    expect((await app.inject({ method: "DELETE", url: "/v1/sync/calendars", headers })).statusCode).toBe(202);
    await runCleanup();
    expect(await accounts.listAccounts(user)).toHaveLength(1);
    resume.resolve();
    await delivery;
    expect(deletions).toHaveLength(1);
    expect([...remote.values()]).not.toContain("in-flight");
    await runCleanup();
    expect(await accounts.listAccounts(user)).toEqual([]);
  } finally {
    resume.resolve();
    await delivery;
    registerProvider(apple);
  }
});
