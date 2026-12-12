import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, isNotNull, isNull, lte, ne, or } from "drizzle-orm";
import { db } from "../db/client.js";
import { calendarAccounts, calendarCleanups, calendarDestinations, eventDeliveries, sourceEvents } from "../db/schema/index.js";
import { getProvider } from "../providers/registry.js";
import { buildProviderContext } from "../services/accounts.js";
import { providerStatus } from "../providers/errors.js";
import { cleanupPhase } from "../services/calendarCleanupState.js";

const LEASE_MS = 5 * 60_000;
const MAX_PER_TICK = 20;

function claimDelivery() {
  const now = new Date();
  return db.transaction((tx) => {
    const row = tx.select({
      delivery: eventDeliveries,
      event: sourceEvents,
      accountId: calendarAccounts.id,
      provider: calendarAccounts.provider,
      accountStatus: calendarAccounts.status,
      refreshable: isNotNull(calendarAccounts.refreshTokenEnc),
      calendarId: calendarDestinations.calendarId,
      cleanupPhase: calendarCleanups.phase,
    }).from(eventDeliveries)
      .innerJoin(calendarDestinations, eq(calendarDestinations.id, eventDeliveries.destinationId))
      .innerJoin(calendarAccounts, eq(calendarAccounts.id, calendarDestinations.accountId))
      .innerJoin(sourceEvents, and(
        eq(sourceEvents.id, eventDeliveries.sourceEventId),
        eq(sourceEvents.endUserId, calendarAccounts.endUserId),
      ))
      .leftJoin(calendarCleanups, eq(calendarCleanups.endUserId, sourceEvents.endUserId))
      .where(and(
        or(
          and(eq(calendarCleanups.phase, "deleting"), eq(eventDeliveries.cleanupDeleted, false)),
          and(
            or(isNull(calendarCleanups.phase), eq(calendarCleanups.phase, "completed")),
            eq(calendarDestinations.enabled, true), ne(calendarAccounts.status, "revoked"),
          ),
        ),
        lte(eventDeliveries.nextAttemptAt, now),
        or(isNull(eventDeliveries.leaseUntil), lte(eventDeliveries.leaseUntil, now)),
      )).orderBy(asc(eventDeliveries.nextAttemptAt), asc(eventDeliveries.destinationId)).limit(1).get();
    if (!row) return undefined;

    const leaseId = randomUUID();
    tx.update(eventDeliveries).set({ leaseId, leaseUntil: new Date(now.getTime() + LEASE_MS) })
      .where(and(
        eq(eventDeliveries.destinationId, row.delivery.destinationId),
        eq(eventDeliveries.sourceEventId, row.event.id),
      )).run();
    return { ...row, leaseId, deleting: row.cleanupPhase === "deleting" };
  }, { behavior: "immediate" });
}

type ClaimedDelivery = NonNullable<ReturnType<typeof claimDelivery>>;

function completeDelivery(
  row: ClaimedDelivery,
  result: { providerEventId: string | null } | { lastError: string; retryable: boolean },
) {
  db.transaction((tx) => {
    const current = tx.select({ version: sourceEvents.version }).from(sourceEvents)
      .where(eq(sourceEvents.id, row.event.id)).get();
    if (!current) return;
    const hasNewVersion = current.version !== row.event.version;
    const cleanupStarted = !row.deleting && cleanupPhase(row.event.endUserId) === "deleting";
    const success = "providerEventId" in result;
    const superseded = hasNewVersion || cleanupStarted;
    const attempts = success || superseded ? 0 : row.delivery.attempts + 1;
    const delay = Math.min(15_000 * 2 ** Math.min(attempts - 1, 8), 15 * 60_000);
    const nextAttemptAt = superseded ? new Date()
      : !success && result.retryable ? new Date(Date.now() + delay) : null;

    tx.update(eventDeliveries).set({
      leaseId: null,
      leaseUntil: null,
      attempts,
      nextAttemptAt,
      lastError: success || superseded ? null : result.lastError,
      ...(success && row.deleting ? { cleanupDeleted: true } : {}),
      ...(success && !row.deleting ? {
        providerEventId: result.providerEventId,
        appliedVersion: row.event.version,
        generation: row.delivery.generation + (row.event.event === null ? 1 : 0),
      } : {}),
    }).where(and(
      eq(eventDeliveries.destinationId, row.delivery.destinationId),
      eq(eventDeliveries.sourceEventId, row.event.id),
      eq(eventDeliveries.leaseId, row.leaseId),
    )).run();
  }, { behavior: "immediate" });
}

export async function dispatchEventDeliveries(): Promise<void> {
  for (let index = 0; index < MAX_PER_TICK; index++) {
    const row = claimDelivery();
    if (!row) return;

    const provider = getProvider(row.provider);
    if (!provider.writeManagedEvent) {
      completeDelivery(row, { lastError: "unsupported_provider", retryable: false });
      continue;
    }

    let providerEventId: string | null;
    try {
      const context = await buildProviderContext(row.accountId, row.event.endUserId);
      if (row.deleting && !context.accessToken) {
        completeDelivery(row, { lastError: "credentials_missing", retryable: false });
        continue;
      }
      const stableId = createHash("sha256")
        .update(`${row.delivery.destinationId}:${row.event.id}:${row.delivery.generation}`).digest("hex");
      providerEventId = await provider.writeManagedEvent(context, row.calendarId, {
        stableId,
        providerEventId: row.delivery.providerEventId,
        version: row.event.version,
        event: row.deleting ? null : row.event.event,
      });
    } catch (error) {
      const status = providerStatus(error);
      const canRefresh = row.accountStatus === "active" && row.refreshable
        && ["google", "microsoft"].includes(row.provider);
      completeDelivery(row, {
        lastError: status ? `provider_${status}` : "provider_unavailable",
        retryable: status === undefined || status >= 500 || [408, 409, 412, 425, 429].includes(status)
          || (status === 401 && (!row.deleting || Boolean(canRefresh))),
      });
      continue;
    }
    completeDelivery(row, { providerEventId });
  }
}
