import { createHash } from "node:crypto";
import { and, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { db } from "../db/client.js";
import { calendarAccounts, calendarDestinations, eventDeliveries, receivedEventBatches, sourceEvents } from "../db/schema/index.js";
import { CalendarProviderError, providerStatus } from "../providers/errors.js";
import { getProvider } from "../providers/registry.js";
import type { SourceEventInput } from "../providers/types.js";
import { getCalendar } from "./calendars.js";
import { assertNoCalendarCleanup } from "./calendarCleanupState.js";

export type SourceEventChange =
  | { uid: string; version: number; operation: "upsert"; event: SourceEventInput }
  | { uid: string; version: number; operation: "delete" };

function requestError(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode });
}

const deliveryKey = [eventDeliveries.destinationId, eventDeliveries.sourceEventId];

export function listDestinations(endUserId: string) {
  return db.select({
    id: calendarDestinations.id,
    accountId: calendarDestinations.accountId,
    calendarId: calendarDestinations.calendarId,
    enabled: calendarDestinations.enabled,
    provider: calendarAccounts.provider,
  }).from(calendarDestinations)
    .innerJoin(calendarAccounts, eq(calendarAccounts.id, calendarDestinations.accountId))
    .where(eq(calendarAccounts.endUserId, endUserId)).all();
}

export async function setDestination(endUserId: string, accountId: string, calendarId: string) {
  assertNoCalendarCleanup(endUserId);
  const ownsAccount = and(eq(calendarAccounts.id, accountId), eq(calendarAccounts.endUserId, endUserId));
  const account = db.select({ provider: calendarAccounts.provider, status: calendarAccounts.status })
    .from(calendarAccounts).where(ownsAccount).get();
  if (!account) throw requestError(404, "Account not found");
  if (account.status === "revoked") throw requestError(409, "Account needs to be connected again");
  if (!getProvider(account.provider).writeManagedEvent) {
    throw requestError(422, "Provider does not support event delivery");
  }

  const calendar = await getCalendar(accountId, calendarId, endUserId).catch((error: unknown) => {
    const status = providerStatus(error);
    if (status === 404) throw requestError(404, "Calendar not found");
    if (status === 401 || status === 403) throw requestError(422, "Calendar access is unavailable");
    throw new CalendarProviderError("Provider calendar lookup failed", account.provider, 502);
  });
  if (!calendar.providerCalendarId) throw requestError(422, "Calendar has no provider ID");
  if (calendar.writeAccess === "unknown") throw requestError(422, "Calendar write access could not be verified");
  if (calendar.readOnly) throw requestError(422, "Calendar is read-only");

  return db.transaction((tx) => {
    assertNoCalendarCleanup(endUserId);
    if (!tx.select({ id: calendarAccounts.id }).from(calendarAccounts).where(ownsAccount).get()) {
      throw requestError(404, "Account not found");
    }
    tx.update(calendarDestinations).set({ enabled: false })
      .where(and(eq(calendarDestinations.accountId, accountId), ne(calendarDestinations.calendarId, calendar.providerCalendarId)))
      .run();
    const destination = tx.insert(calendarDestinations).values({
      id: uuidv7(), accountId, calendarId: calendar.providerCalendarId,
    }).onConflictDoUpdate({
      target: [calendarDestinations.accountId, calendarDestinations.calendarId],
      set: { enabled: true },
    }).returning().get();

    // A newly enabled calendar receives the current source events, including updates missed while disabled.
    const now = new Date();
    const events = tx.select({ id: sourceEvents.id }).from(sourceEvents).leftJoin(eventDeliveries, and(
      eq(eventDeliveries.sourceEventId, sourceEvents.id),
      eq(eventDeliveries.destinationId, destination.id),
    )).where(and(
      eq(sourceEvents.endUserId, endUserId),
      or(isNotNull(sourceEvents.event), isNotNull(eventDeliveries.sourceEventId)),
      or(isNull(eventDeliveries.appliedVersion), ne(eventDeliveries.appliedVersion, sourceEvents.version)),
    )).all();
    for (const event of events) {
      tx.insert(eventDeliveries).values({
        destinationId: destination.id, sourceEventId: event.id, nextAttemptAt: now,
      }).onConflictDoUpdate({
        target: deliveryKey, set: { nextAttemptAt: now, attempts: 0, lastError: null },
      }).run();
    }
    return { ...destination, provider: account.provider };
  }, { behavior: "immediate" });
}

export function disableDestination(endUserId: string, accountId: string) {
  assertNoCalendarCleanup(endUserId);
  const owned = db.select({ id: calendarAccounts.id }).from(calendarAccounts)
    .where(and(eq(calendarAccounts.id, accountId), eq(calendarAccounts.endUserId, endUserId))).get();
  if (!owned) throw requestError(404, "Account not found");
  db.update(calendarDestinations).set({ enabled: false }).where(eq(calendarDestinations.accountId, accountId)).run();
}

export function receiveEventBatch(endUserId: string, source: string, batchId: string, changes: SourceEventChange[]) {
  const sorted = [...changes].sort((a, b) => a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0);
  const hash = createHash("sha256").update(JSON.stringify(sorted)).digest("hex");
  const now = new Date();

  return db.transaction((tx) => {
    const previous = tx.select({ hash: receivedEventBatches.hash }).from(receivedEventBatches).where(and(
      eq(receivedEventBatches.endUserId, endUserId), eq(receivedEventBatches.source, source),
      eq(receivedEventBatches.batchId, batchId),
    )).get();
    if (previous) {
      if (previous.hash !== hash) throw requestError(409, "Batch ID already used with different content");
      return { batch_id: batchId, duplicate: true };
    }
    assertNoCalendarCleanup(endUserId);
    const destinations = tx.select({ id: calendarDestinations.id }).from(calendarDestinations)
      .innerJoin(calendarAccounts, eq(calendarAccounts.id, calendarDestinations.accountId))
      .where(and(
        eq(calendarAccounts.endUserId, endUserId),
        eq(calendarDestinations.enabled, true),
        ne(calendarAccounts.status, "revoked"),
      )).all();

    for (const change of sorted) {
      const identity = and(eq(sourceEvents.endUserId, endUserId), eq(sourceEvents.source, source), eq(sourceEvents.uid, change.uid));
      const previous = tx.select().from(sourceEvents).where(identity).get();
      const event = change.operation === "upsert" ? change.event : null;
      if (previous && previous.version >= change.version) {
        if (previous.version === change.version && JSON.stringify(previous.event) !== JSON.stringify(event)) {
          throw requestError(409, "Event version already used with different content");
        }
        continue;
      }
      const row = tx.insert(sourceEvents).values({
        id: uuidv7(), endUserId, source, uid: change.uid, event, version: change.version,
      }).onConflictDoUpdate({
        target: [sourceEvents.endUserId, sourceEvents.source, sourceEvents.uid],
        set: { event, version: change.version },
      }).returning({ id: sourceEvents.id }).get();

      if (event === null) {
        tx.update(eventDeliveries).set({ nextAttemptAt: now, lastError: null, attempts: 0 })
          .where(eq(eventDeliveries.sourceEventId, row.id)).run();
        continue;
      }
      for (const destination of destinations) {
        tx.insert(eventDeliveries).values({
          destinationId: destination.id, sourceEventId: row.id, nextAttemptAt: now,
        }).onConflictDoUpdate({
          target: deliveryKey, set: { nextAttemptAt: now, lastError: null, attempts: 0 },
        }).run();
      }
    }
    tx.insert(receivedEventBatches).values({ endUserId, source, batchId, hash, receivedAt: now }).run();
    return { batch_id: batchId, duplicate: false };
  }, { behavior: "immediate" });
}

export function deliveryStatus(endUserId: string) {
  return db.select({
    destinationId: calendarDestinations.id,
    pending: sql<number>`sum(case when ${eventDeliveries.nextAttemptAt} is not null then 1 else 0 end)`.mapWith(Number),
    failed: sql<number>`sum(case when ${eventDeliveries.lastError} is not null and ${eventDeliveries.nextAttemptAt} is null then 1 else 0 end)`.mapWith(Number),
  }).from(calendarDestinations)
    .innerJoin(calendarAccounts, eq(calendarAccounts.id, calendarDestinations.accountId))
    .leftJoin(eventDeliveries, eq(eventDeliveries.destinationId, calendarDestinations.id))
    .where(and(eq(calendarAccounts.endUserId, endUserId), eq(calendarDestinations.enabled, true)))
    .groupBy(calendarDestinations.id).all();
}
