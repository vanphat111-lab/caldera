import type { SourceEventInput } from "./types.js";

export function endOrDefault({ start, end }: SourceEventInput): SourceEventInput["start"] {
  if (end !== undefined) return end;

  if ("date" in start) {
    const nextDay = new Date(`${start.date}T00:00:00Z`);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    return { date: nextDay.toISOString().split("T")[0]! };
  }

  return {
    dateTime: new Date(Date.parse(start.dateTime) + 5 * 60_000).toISOString(),
    timeZone: start.timeZone,
  };
}
