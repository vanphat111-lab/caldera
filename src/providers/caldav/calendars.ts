import { DAVNamespaceShort as DAV } from "tsdav";
import type { ProviderContext, UnifiedCalendar } from "../types.js";
import { NotFoundError } from "../errors.js";
import { makeCalDAVClient } from "./client.js";
import { shouldSkipCalendar, extractCalendarColor } from "./ics.js";

// tsdav replaces its default property request when custom properties are supplied.
const calendarProperties = {
  [`${DAV.CALDAV}:calendar-description`]: {},
  [`${DAV.CALDAV}:calendar-timezone`]: {},
  [`${DAV.DAV}:displayname`]: {},
  [`${DAV.CALDAV_APPLE}:calendar-color`]: {},
  [`${DAV.CALENDAR_SERVER}:getctag`]: {},
  [`${DAV.DAV}:resourcetype`]: {},
  [`${DAV.CALDAV}:supported-calendar-component-set`]: {},
  [`${DAV.DAV}:sync-token`]: {},
  [`${DAV.DAV}:current-user-privilege-set`]: {},
};

function writeAccess(value: unknown): NonNullable<UnifiedCalendar["writeAccess"]> {
  if (!value || typeof value !== "object" || !("privilege" in value)) return "unknown";
  const provided = Array.isArray(value.privilege) ? value.privilege : [value.privilege];
  const privileges = new Set(provided.flatMap((entry: unknown) =>
    entry && typeof entry === "object" ? Object.keys(entry) : [],
  ));
  if (privileges.size === 0) return "unknown";
  if (privileges.has("all") || privileges.has("write")) return "granted";
  return ["bind", "unbind", "writeContent"].every((name) => privileges.has(name)) ? "granted" : "denied";
}

export async function listCalendars(ctx: ProviderContext, verifyWriteAccess = true): Promise<UnifiedCalendar[]> {
  const client = makeCalDAVClient(ctx);
  await client.login();
  const davCals = await client.fetchCalendars(verifyWriteAccess ? {
    props: calendarProperties,
    projectedProps: { currentUserPrivilegeSet: true },
  } : undefined);

  return davCals
    .filter((c) => !shouldSkipCalendar(typeof c.displayName === "string" ? c.displayName : ""))
    .map((c) => {
      const raw = (c as Record<string, unknown>)["calendarColor"] ?? undefined;
      const rawName = c.displayName;
      const name = typeof rawName === "string" ? rawName : (rawName ? String(rawName) : c.url);
      const access = verifyWriteAccess ? writeAccess(c.projectedProps?.["currentUserPrivilegeSet"]) : undefined;
      const cal: import("../types.js").UnifiedCalendar = {
        id: c.url,
        providerCalendarId: c.url,
        calendarAccountId: ctx.calendarAccountId,
        name,
        isPrimary: false,
        readOnly: access !== undefined && access !== "granted",
        ...(access === undefined ? {} : { writeAccess: access }),
      };
      const color = extractCalendarColor(raw);
      if (color) cal.color = color;
      const tz = (c as Record<string, unknown>)["timezone"] as string | undefined;
      if (tz) cal.timezone = tz;
      return cal;
    });
}

export async function getCalendar(
  ctx: ProviderContext,
  calendarId: string,
  verifyWriteAccess = true,
): Promise<UnifiedCalendar> {
  const cals = await listCalendars(ctx, verifyWriteAccess);
  const cal = cals.find((c) => c.providerCalendarId === calendarId);
  if (!cal) throw new NotFoundError(verifyWriteAccess ? "apple" : "caldav_generic", "Calendar");
  return cal;
}
