import ICAL from "ical.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeManagedEvent as writeApple } from "../../providers/caldav/managedEvents.js";
import { writeManagedEvent as writeGoogle } from "../../providers/google/managedEvents.js";
import { writeManagedEvent as writeMicrosoft } from "../../providers/microsoft/managedEvents.js";
import type { ManagedEventChange } from "../../providers/types.js";

const sdk = vi.hoisted(() => ({ patch: vi.fn(), insert: vi.fn(), delete: vi.fn() }));
vi.mock("googleapis", () => ({
  google: { auth: { OAuth2: class { setCredentials() {} } }, calendar: () => ({ events: sdk }) },
}));

const context = { calendarAccountId: "account", email: "student@example.test", accessToken: "fixture-token" };
const change: ManagedEventChange = {
  stableId: "a".repeat(64), providerEventId: null, version: 1,
  event: {
    title: "Học, phòng 1; thay đổi",
    color: "royalblue",
    description: "Buổi học\nXem Moodle",
    start: { dateTime: "2026-12-21T07:00:00+07:00", timeZone: "Asia/Ho_Chi_Minh" },
    end: { dateTime: "2026-12-21T08:00:00+07:00", timeZone: "Asia/Ho_Chi_Minh" },
    sourceUrl: "https://school.example.test/course/123",
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("provider writes for managed events", () => {
  it("uses the same Google event ID when the create response is lost", async () => {
    sdk.patch.mockRejectedValueOnce({ response: { status: 404 } }).mockResolvedValue({});
    sdk.insert.mockRejectedValueOnce(new Error("fixture: lost response"));
    await expect(writeGoogle(context, "google-cal", change)).rejects.toThrow("lost response");
    await expect(writeGoogle(context, "google-cal", change)).resolves.toBe(change.stableId);
    expect(sdk.insert).toHaveBeenCalledTimes(1);
    expect(sdk.insert).toHaveBeenCalledWith(expect.objectContaining({
      calendarId: "google-cal",
      requestBody: expect.objectContaining({
        id: change.stableId,
        colorId: "9",
        source: { title: "Source", url: change.event?.sourceUrl },
      }),
    }), expect.anything());
    expect(sdk.patch.mock.calls[1]?.[0]).toMatchObject({ calendarId: "google-cal", eventId: change.stableId });
  });

  it("writes and deletes the same CalDAV resource, preserving UTC and escaped text", async () => {
    let content: string | undefined;
    const dav = vi.fn(async (input: URL, init: RequestInit) => {
      expect(input.href).toBe(`https://p01-caldav.icloud.com/calendars/uth/${change.stableId}.ics`);
      const headers = new Headers(init.headers);
      if (init.method === "GET") {
        return content ? new Response(content, { headers: { etag: '"previous"' } })
          : new Response(null, { status: 404 });
      }
      expect(headers.get(content ? "if-match" : "if-none-match")).toBe(content ? '"previous"' : "*");
      content = init.method === "PUT" ? String(init.body) : undefined;
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", dav);
    const calendarId = "https://p01-caldav.icloud.com/calendars/uth";
    await expect(writeApple(context, calendarId, {
      ...change, event: { ...change.event!, color: "royalblue" },
    })).resolves.toBe(change.stableId);
    const saved = new ICAL.Component(ICAL.parse(content!)).getFirstSubcomponent("vevent")!;
    expect(saved.getFirstPropertyValue("summary")).toBe(change.event?.title);
    expect(saved.getFirstPropertyValue("description")).toBe(change.event?.description);
    expect(saved.getFirstPropertyValue("url")).toBe(change.event?.sourceUrl);
    expect(saved.getFirstPropertyValue("color")).toBe("royalblue");
    expect((saved.getFirstPropertyValue("dtstart") as ICAL.Time).toJSDate().toISOString()).toBe("2026-12-21T00:00:00.000Z");
    await writeApple(context, calendarId, { ...change, version: 2 });
    await expect(writeApple(context, calendarId, { ...change, event: null })).resolves.toBeNull();
    expect(content).toBeUndefined();
    expect(dav.mock.calls.map(([, init]) => init.method)).toEqual(["GET", "PUT", "GET", "PUT", "GET", "DELETE"]);
  });

  it("reconciles a Microsoft create against the chosen calendar before posting again", async () => {
    let created = false;
    const requests = vi.fn(async (url: string, options: RequestInit) => {
      expect(url).toContain("/me/calendars/secondary/events");
      if (!options.method) return Response.json({ value: created ? [{ id: "remote" }] : [] });
      const body = JSON.parse(String(options.body));
      expect(body.start).toEqual({ dateTime: "2026-12-21T00:00:00.000", timeZone: "UTC" });
      if (options.method === "POST") {
        expect(body.transactionId).toMatch(/^[a-f0-9]{64}$/);
        expect(body.singleValueExtendedProperties[0].value).toBe(change.stableId);
        created = true;
        return new Response(null, { status: 409 });
      }
      expect(url.endsWith("/remote")).toBe(true);
      return Response.json({ id: "remote" });
    });
    vi.stubGlobal("fetch", requests);
    await expect(writeMicrosoft(context, "secondary", change)).rejects.toMatchObject({ statusCode: 409 });
    await expect(writeMicrosoft(context, "secondary", change)).resolves.toBe("remote");
    expect(requests.mock.calls.filter(([, options]) => options.method === "POST")).toHaveLength(1);
  });

  it("creates an Outlook color category and preserves the user's existing categories", async () => {
    const scoped = { ...context, calendarAccountId: "outlook-with-colors", scopes: ["MailboxSettings.ReadWrite"] };
    const requests = vi.fn(async (url: string, options: RequestInit) => {
      if (url.endsWith("/outlook/masterCategories")) {
        if (options.method === "POST") {
          expect(JSON.parse(String(options.body))).toEqual({ displayName: "Caldera Blue", color: "preset7" });
          return Response.json({ id: "category", displayName: "Caldera Blue" }, { status: 201 });
        }
        return Response.json({ value: [] });
      }
      if (url.includes("$select=categories")) return Response.json({ categories: ["Personal", "Caldera Red"] });
      expect(options.method).toBe("PATCH");
      expect(JSON.parse(String(options.body)).categories).toEqual(["Personal", "Caldera Blue"]);
      return Response.json({ id: "event-id" });
    });
    vi.stubGlobal("fetch", requests);
    await writeMicrosoft(scoped, "secondary", { ...change, providerEventId: "event-id" });
    await writeMicrosoft(scoped, "secondary", { ...change, providerEventId: "event-id", version: 2 });
    expect(requests.mock.calls.filter(([url, options]) =>
      url.endsWith("/outlook/masterCategories") && options.method === "POST")).toHaveLength(1);
  });

  it("continues the Outlook event write if category access is denied", async () => {
    const scoped = { ...context, calendarAccountId: "outlook-color-denied", scopes: ["MailboxSettings.ReadWrite"] };
    vi.stubGlobal("fetch", vi.fn(async (url: string, options: RequestInit) => {
      if (url.endsWith("/outlook/masterCategories")) return new Response(null, { status: 403 });
      expect(options.method).toBe("PATCH");
      expect(JSON.parse(String(options.body))).not.toHaveProperty("categories");
      return Response.json({ id: "event-id" });
    }));
    await expect(writeMicrosoft(scoped, "secondary", { ...change, providerEventId: "event-id" }))
      .resolves.toBe("event-id");
  });
});
