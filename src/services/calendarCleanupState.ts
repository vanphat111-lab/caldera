import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db/client.js";
import { calendarAccounts, calendarCleanups, calendarDestinations, eventDeliveries } from "../db/schema/index.js";

export function cleanupPhase(endUserId: string) {
  return db.select({ phase: calendarCleanups.phase }).from(calendarCleanups)
    .where(eq(calendarCleanups.endUserId, endUserId)).get()?.phase;
}

export function cleanupRequestTime(endUserId: string) {
  return db.select({ requestedAt: calendarCleanups.requestedAt }).from(calendarCleanups)
    .where(eq(calendarCleanups.endUserId, endUserId)).get()?.requestedAt.getTime();
}

export function cleanupConflict() {
  return Object.assign(new Error("Calendar cleanup is in progress"), { statusCode: 409 });
}

export function assertNoCalendarCleanup(endUserId: string) {
  const phase = cleanupPhase(endUserId);
  if (phase && phase !== "completed") throw cleanupConflict();
}

export function userDeliveryScope(endUserId: string, accountId?: string) {
  return inArray(eventDeliveries.destinationId, db.select({ id: calendarDestinations.id })
    .from(calendarDestinations)
    .innerJoin(calendarAccounts, eq(calendarAccounts.id, calendarDestinations.accountId))
    .where(and(eq(calendarAccounts.endUserId, endUserId), accountId ? eq(calendarAccounts.id, accountId) : undefined)));
}
