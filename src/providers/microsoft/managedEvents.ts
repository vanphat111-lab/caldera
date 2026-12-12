import { createHash } from "node:crypto";
import { CalendarProviderError, providerStatus } from "../errors.js";
import type { ManagedEventChange, ProviderContext } from "../types.js";
import { endOrDefault } from "../eventTimes.js";
import { graphFetch } from "./graphFetch.js";
import { resolveOutlookEventColor, setOutlookEventColor } from "./colors.js";

const managedIdProperty = "String {b3fd0c0a-71c9-4957-8e21-5daef8e299aa} Name CalderaManagedId";

export async function writeManagedEvent(ctx: ProviderContext, calendarId: string, change: ManagedEventChange) {
  const { event, stableId } = change;
  const collection = `/me/calendars/${encodeURIComponent(calendarId)}/events`;
  const request = <T>(path: string, options: RequestInit = {}) => graphFetch<T>(ctx, path, {
    ...options, signal: AbortSignal.timeout(45_000),
  });
  const query = new URLSearchParams({
    "$select": "id",
    "$filter": `singleValueExtendedProperties/any(ep: ep/id eq '${managedIdProperty}' and ep/value eq '${stableId}')`,
    "$top": "2",
  });
  const locate = async () => {
    const { value } = await request<{ value: { id: string }[] }>(`${collection}?${query}`);
    if (value.length > 1) throw new CalendarProviderError("Multiple Outlook events have the same managed ID", "microsoft", 422);
    return value[0]?.id;
  };
  let eventId = change.providerEventId ?? await locate();

  if (!event) {
    if (eventId) {
      try { await request(`${collection}/${encodeURIComponent(eventId)}`, { method: "DELETE" }); }
      catch (error) {
        if (providerStatus(error) !== 404) throw error;
        if (change.providerEventId) {
          const found = await locate();
          if (found && found !== eventId) {
            try { await request(`${collection}/${encodeURIComponent(found)}`, { method: "DELETE" }); }
            catch (retryError) { if (providerStatus(retryError) !== 404) throw retryError; }
          }
        }
      }
    }
    return null;
  }

  const time = (value: typeof event.start) => ({
    dateTime: "date" in value ? `${value.date}T00:00:00` : new Date(value.dateTime).toISOString().slice(0, -1),
    timeZone: "UTC",
  });
  const body = {
    subject: event.title,
    body: { contentType: "text", content: [event.description, event.sourceUrl].filter(Boolean).join("\n\n") },
    location: { displayName: event.location?.displayName ?? "" },
    start: time(event.start),
    end: time(endOrDefault(event)),
    isAllDay: "date" in event.start,
    showAs: event.transparency === "transparent" ? "free" : "busy",
  };
  const colorCategory = await resolveOutlookEventColor(ctx, event.color);
  const patchEvent = async (id: string) => {
    const path = `${collection}/${encodeURIComponent(id)}`;
    let categories: string[] | undefined;
    if (colorCategory !== undefined) {
      try {
        const existing = await request<{ categories?: string[] }>(`${path}?$select=categories`);
        categories = setOutlookEventColor(existing.categories ?? [], colorCategory);
      } catch (error) {
        if (providerStatus(error) === 404) throw error;
      }
    }
    await request(path, { method: "PATCH", body: JSON.stringify({ ...body, categories }) });
  };
  if (eventId) {
    try {
      await patchEvent(eventId);
      return eventId;
    } catch (error) {
      if (providerStatus(error) !== 404) throw error;
      const found = await locate();
      if (found && found !== eventId) {
        eventId = found;
        await patchEvent(found);
        return eventId;
      }
    }
  }
  const created = await request<{ id: string }>(collection, {
    method: "POST",
    body: JSON.stringify({
      ...body,
      ...(colorCategory ? { categories: [colorCategory] } : {}),
      transactionId: createHash("sha256").update(`${stableId}:${change.version}`).digest("hex"),
      singleValueExtendedProperties: [{ id: managedIdProperty, value: stableId }],
    }),
  });
  return created.id;
}
