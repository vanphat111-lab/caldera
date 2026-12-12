import ICAL from "ical.js";
import { CalendarProviderError } from "../errors.js";
import type { SourceEventInput, ManagedEventChange, ProviderContext } from "../types.js";
import { caldavEventColor } from "./colors.js";

function encodeEvent(uid: string, input: SourceEventInput, version: number) {
  const calendar = new ICAL.Component("vcalendar");
  calendar.addPropertyWithValue("version", "2.0");
  calendar.addPropertyWithValue("prodid", "-//Caldera//EN");
  const event = new ICAL.Component("vevent");
  const date = (value: SourceEventInput["start"]) => "date" in value
    ? ICAL.Time.fromDateString(value.date)
    : ICAL.Time.fromJSDate(new Date(value.dateTime), true);
  event.addPropertyWithValue("uid", uid);
  event.addPropertyWithValue("dtstamp", ICAL.Time.fromJSDate(new Date(), true));
  event.addPropertyWithValue("dtstart", date(input.start));
  if (input.end) event.addPropertyWithValue("dtend", date(input.end));
  event.addPropertyWithValue("summary", input.title);
  event.addPropertyWithValue("sequence", Math.min(version, 2_147_483_647));
  event.addPropertyWithValue("transp", (input.transparency ?? "opaque").toUpperCase());
  if (input.description) event.addPropertyWithValue("description", input.description);
  if (input.location?.displayName) event.addPropertyWithValue("location", input.location.displayName);
  if (input.sourceUrl) event.addPropertyWithValue("url", input.sourceUrl);
  const colorName = caldavEventColor(input.color);
  if (colorName) {
    const color = new ICAL.Property("color");
    color.resetType("text");
    color.setValue(colorName);
    event.addProperty(color);
  }
  calendar.addSubcomponent(event);
  return `${calendar.toString()}\r\n`;
}

export async function writeManagedEvent(ctx: ProviderContext, calendarId: string, change: ManagedEventChange) {
  const calendar = new URL(calendarId);
  if (calendar.protocol !== "https:" || calendar.username || calendar.password || calendar.search || calendar.hash) {
    throw new CalendarProviderError("Invalid CalDAV calendar URL", "caldav", 422);
  }
  if (!calendar.pathname.endsWith("/")) calendar.pathname += "/";
  const url = new URL(`${change.stableId}.ics`, calendar);
  const authorization = `Basic ${Buffer.from(`${ctx.email ?? ""}:${ctx.accessToken}`, "utf8").toString("base64")}`;
  const request = (options: RequestInit) => fetch(url, {
    ...options,
    headers: { Authorization: authorization, ...options.headers },
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });

  const existing = await request({ method: "GET" });
  const etag = existing.headers.get("etag") ?? "*";
  if (existing.ok) {
    const calendar = new ICAL.Component(ICAL.parse(await existing.text()));
    const events = calendar.getAllSubcomponents("vevent");
    if (events.length !== 1 || events[0]?.getFirstPropertyValue("uid") !== change.stableId) {
      throw new CalendarProviderError("CalDAV resource has a different UID", "caldav", 422);
    }
  } else {
    await existing.body?.cancel();
    if (existing.status !== 404 && (change.event || existing.status !== 410)) {
      throw new CalendarProviderError("CalDAV lookup failed", "caldav", existing.status);
    }
  }

  if (!change.event && !existing.ok) return null;
  const result = change.event
    ? await request({
        method: "PUT",
        headers: {
          "Content-Type": "text/calendar; charset=utf-8",
          ...(existing.ok ? { "If-Match": etag } : { "If-None-Match": "*" }),
        },
        body: encodeEvent(change.stableId, change.event, change.version),
      })
    : await request({ method: "DELETE", headers: { "If-Match": etag } });
  await result.body?.cancel();
  if (!result.ok && (change.event || ![404, 410].includes(result.status))) {
    throw new CalendarProviderError("CalDAV write failed", "caldav", result.status);
  }
  return change.event ? change.stableId : null;
}
