import { describe, expect, it, vi } from "vitest";
import { listCalendars } from "../../providers/caldav/calendars.js";

const delivery = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("../../providers/caldav/client.js", async () => {
  const { fetchCalendars } = await import("tsdav");
  return {
    makeCalDAVClient: () => ({
      login: async () => {},
      fetchCalendars: (options?: Parameters<typeof fetchCalendars>[0]) => fetchCalendars({
        ...options,
        account: {
          accountType: "caldav",
          serverUrl: "https://caldav.icloud.com",
          rootUrl: "https://caldav.icloud.com/",
          homeUrl: "https://caldav.icloud.com/calendars/",
        },
        fetch: delivery.fetch,
      }),
    }),
  };
});

const ctx = { accessToken: "fixture", calendarAccountId: "icloud" };

function multistatus(contents: string) {
  return new Response(`<?xml version="1.0"?>
    <d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${contents}</d:multistatus>`, {
    status: 207, headers: { "Content-Type": "application/xml" },
  });
}

function calendar(name: string, privileges: string | null) {
  const acl = privileges === null ? "" : `<d:current-user-privilege-set>${privileges}</d:current-user-privilege-set>`;
  const unsupported = privileges === null
    ? `<d:propstat><d:prop><d:current-user-privilege-set/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat>`
    : "";
  return `<d:response><d:href>/calendars/${name}/</d:href>
    <d:propstat><d:prop><d:displayname>${name}</d:displayname>
      <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
      <c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>
      ${acl}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>${unsupported}</d:response>`;
}

describe("iCloud CalDAV privileges", () => {
  it("interprets aggregate and individual write privileges from a WebDAV multistatus", async () => {
    delivery.fetch.mockImplementation(async (url: string, init: RequestInit) => {
      const body = String(init.body);
      if (url === "https://caldav.icloud.com/calendars/") {
        expect(init.method).toBe("PROPFIND");
        expect(body).toContain("current-user-privilege-set");
        return multistatus([
          calendar("aggregate", "<d:privilege><d:write/></d:privilege>"),
          calendar("individual", [
            "<d:privilege><d:bind/></d:privilege>",
            "<d:privilege><d:write-content/></d:privilege>",
            "<d:privilege><d:unbind/></d:privilege>",
          ].join("")),
          calendar("limited", "<d:privilege><d:bind/></d:privilege>"),
          calendar("shared", "<d:privilege><d:read/></d:privilege>"),
          calendar("missing", null),
        ].join(""));
      }
      expect(body).toContain("supported-report-set");
      return multistatus("<d:response><d:href>/calendars/test/</d:href><d:propstat><d:prop><d:supported-report-set/></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>");
    });

    const calendars = await listCalendars(ctx);
    expect(calendars.map(({ name, readOnly, writeAccess }) => ({ name, readOnly, writeAccess }))).toEqual([
      { name: "aggregate", readOnly: false, writeAccess: "granted" },
      { name: "individual", readOnly: false, writeAccess: "granted" },
      { name: "limited", readOnly: true, writeAccess: "denied" },
      { name: "shared", readOnly: true, writeAccess: "denied" },
      { name: "missing", readOnly: true, writeAccess: "unknown" },
    ]);
  });
});
