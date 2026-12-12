import type { calendar_v3 } from "googleapis";
import { providerStatus } from "../errors.js";
import type { ManagedEventChange, ProviderContext } from "../types.js";
import { endOrDefault } from "../eventTimes.js";
import { makeGoogleClient } from "./client.js";
import { googleEventColor } from "./colors.js";

export async function writeManagedEvent(ctx: ProviderContext, calendarId: string, change: ManagedEventChange) {
  const { event, stableId: eventId } = change;
  const { events } = makeGoogleClient(ctx);
  const options = { timeout: 20_000 };

  if (!event) {
    try { await events.delete({ calendarId, eventId }, options); }
    catch (error) { if (![404, 410].includes(providerStatus(error) ?? 0)) throw error; }
    return null;
  }

  const color = googleEventColor(event.color);
  const requestBody: calendar_v3.Schema$Event = {
    summary: event.title,
    start: event.start,
    end: endOrDefault(event),
    description: [event.description, event.sourceUrl].filter(Boolean).join("\n\n"),
    location: event.location?.displayName ?? "",
    transparency: event.transparency ?? "opaque",
    colorId: color ?? null,
    source: event.sourceUrl ? { title: "Source", url: event.sourceUrl } : null,
  };

  try {
    await events.patch({ calendarId, eventId, requestBody }, options);
  } catch (error) {
    if (providerStatus(error) !== 404) throw error;
    try {
      await events.insert({ calendarId, requestBody: { ...requestBody, id: eventId } }, options);
    } catch (conflict) {
      if (providerStatus(conflict) !== 409) throw conflict;
      await events.patch({ calendarId, eventId, requestBody }, options);
    }
  }
  return eventId;
}
