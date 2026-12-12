import { and, eq, isNotNull, isNull, lte, ne, notExists, or, sql } from "drizzle-orm";
import { decrypt } from "../crypto/encryption.js";
import { db } from "../db/client.js";
import {
  calendarAccounts, calendarCleanups, calendarDestinations, endUsers, eventDeliveries, oauthStates, sourceEvents, watches,
  type CredentialCleanup,
} from "../db/schema/index.js";
import { providerStatus } from "../providers/errors.js";
import { revokeGoogleToken } from "../providers/google/oauth.js";
import { userDeliveryScope } from "./calendarCleanupState.js";
import { deleteAllUserCalendars } from "./calendars.js";
import { unsubscribeWatch } from "./watches.js";

type Cleanup = typeof calendarCleanups.$inferSelect;
type Account = typeof calendarAccounts.$inferSelect;

function pendingDeliveries(endUserId: string) {
  return and(userDeliveryScope(endUserId), eq(eventDeliveries.cleanupDeleted, false));
}

export function calendarCleanupStatus(endUserId: string) {
  const job = db.select().from(calendarCleanups).where(eq(calendarCleanups.endUserId, endUserId)).get();
  if (!job) return { status: "idle" as const };

  const counts = db.select({
    pending: sql<number>`count(*)`,
    failed: sql<number>`count(case when ${eventDeliveries.lastError} is not null and ${eventDeliveries.nextAttemptAt} is null then 1 end)`,
  }).from(eventDeliveries).where(pendingDeliveries(endUserId)).get();
  const pending = job.phase === "deleting" ? counts?.pending ?? 0 : 0;
  const failed = job.phase === "deleting" ? counts?.failed ?? 0 : 0;
  const blocked = failed ? db.selectDistinct({
    account_id: calendarAccounts.id, provider: calendarAccounts.provider, error: eventDeliveries.lastError,
  }).from(eventDeliveries)
    .innerJoin(calendarDestinations, eq(calendarDestinations.id, eventDeliveries.destinationId))
    .innerJoin(calendarAccounts, eq(calendarAccounts.id, calendarDestinations.accountId))
    .where(and(eq(calendarAccounts.endUserId, endUserId), eq(eventDeliveries.cleanupDeleted, false),
      isNotNull(eventDeliveries.lastError), isNull(eventDeliveries.nextAttemptAt))).all() : [];
  return {
    status: job.phase,
    requested_at: job.requestedAt,
    completed_at: job.completedAt,
    pending_events: pending,
    failed_events: failed,
    blocked_accounts: blocked,
    last_error: job.failure,
    credentials: job.credentials,
  };
}

export function requestCalendarCleanup(endUserId: string) {
  return db.transaction((tx) => {
    const identity = eq(calendarCleanups.endUserId, endUserId);
    const previous = tx.select().from(calendarCleanups).where(identity).get();
    const now = new Date();
    if (previous && previous.phase !== "completed") {
      tx.update(eventDeliveries).set({ nextAttemptAt: now, attempts: 0, lastError: null })
        .where(and(pendingDeliveries(endUserId), isNull(eventDeliveries.nextAttemptAt))).run();
      if (previous.failure) tx.update(calendarCleanups).set({ nextAttemptAt: now }).where(identity).run();
      return calendarCleanupStatus(endUserId);
    }

    const hasData = tx.select({ id: calendarAccounts.id }).from(calendarAccounts)
      .where(eq(calendarAccounts.endUserId, endUserId)).get()
      || tx.select({ id: sourceEvents.id }).from(sourceEvents).where(eq(sourceEvents.endUserId, endUserId)).get()
      || tx.select({ id: oauthStates.stateHash }).from(oauthStates).where(eq(oauthStates.endUserId, endUserId)).get();
    if (previous && !hasData) return calendarCleanupStatus(endUserId);

    const requestedAt = previous ? new Date(Math.max(now.getTime(), previous.requestedAt.getTime() + 1)) : now;
    const values = { phase: "deleting" as const, requestedAt, nextAttemptAt: now,
      completedAt: null, failure: null, credentials: [] };
    tx.insert(calendarCleanups).values({ endUserId, ...values })
      .onConflictDoUpdate({ target: calendarCleanups.endUserId, set: values }).run();
    tx.update(eventDeliveries).set({ nextAttemptAt: now, attempts: 0, lastError: null, cleanupDeleted: false })
      .where(userDeliveryScope(endUserId)).run();
    tx.delete(oauthStates).where(eq(oauthStates.endUserId, endUserId)).run();
    return calendarCleanupStatus(endUserId);
  }, { behavior: "immediate" });
}

function retry(job: Cleanup, operation: string, error: unknown) {
  const status = providerStatus(error);
  db.update(calendarCleanups).set({
    failure: status ? `${operation}_${status}` : `${operation}_unavailable`,
    nextAttemptAt: new Date(Date.now() + 60_000),
  }).where(eq(calendarCleanups.endUserId, job.endUserId)).run();
}

async function stopWatches(endUserId: string) {
  const rows = db.select({ id: watches.id, expiresAt: watches.expiresAt }).from(watches)
    .innerJoin(calendarAccounts, eq(calendarAccounts.id, watches.calendarAccountId))
    .where(eq(calendarAccounts.endUserId, endUserId)).all();
  for (const watch of rows) {
    if (watch.expiresAt > new Date()) {
      try { await unsubscribeWatch(watch.id, endUserId); }
      catch (error) { if (![404, 410].includes(providerStatus(error) ?? 0)) throw error; }
    }
    db.delete(watches).where(eq(watches.id, watch.id)).run();
  }
}

function sharedGoogleGrant(account: Account) {
  // The same user can authorize this Google OAuth client from multiple Caldera users.
  const identity = account.providerAccountId ? eq(calendarAccounts.providerAccountId, account.providerAccountId) : undefined;
  const email = account.email ? sql`lower(${calendarAccounts.email}) = ${account.email.toLowerCase()}` : undefined;
  if (!identity && !email) return false;
  return Boolean(db.select({ id: calendarAccounts.id }).from(calendarAccounts).where(and(
    eq(calendarAccounts.provider, "google"), ne(calendarAccounts.endUserId, account.endUserId),
    or(identity, email), sql`(${calendarAccounts.refreshTokenEnc} is not null or ${calendarAccounts.accessTokenEnc} is not null)`,
  )).get());
}

async function cleanCredential(account: Account): Promise<CredentialCleanup["status"]> {
  const encrypted = account.refreshTokenEnc ?? account.accessTokenEnc;
  if (!encrypted) return "no_credentials";
  if (account.provider !== "google") return "manual_required";
  if (sharedGoogleGrant(account)) return "shared_grant_retained";
  const result = await revokeGoogleToken(decrypt(encrypted));
  if (result === "already_revoked" && account.refreshTokenEnc && account.accessTokenEnc) {
    return revokeGoogleToken(decrypt(account.accessTokenEnc));
  }
  return result;
}

async function finishCleanup(job: Cleanup) {
  const { endUserId } = job;
  const identity = eq(calendarCleanups.endUserId, endUserId);
  const accounts = db.select().from(calendarAccounts).where(eq(calendarAccounts.endUserId, endUserId)).all();
  const credentials = [...job.credentials];
  const processed = new Set(credentials.map((credential) => credential.account_id));
  for (const account of accounts) {
    if (processed.has(account.id)) continue;
    try {
      const status = await cleanCredential(account);
      credentials.push({ account_id: account.id, provider: account.provider, status });
      db.transaction((tx) => {
        tx.update(calendarAccounts).set({ accessTokenEnc: null, refreshTokenEnc: null, status: "revoked" })
          .where(eq(calendarAccounts.id, account.id)).run();
        tx.update(calendarCleanups).set({ credentials }).where(identity).run();
      });
    } catch (error) {
      retry(job, "credential_cleanup", error);
      return;
    }
  }

  db.transaction((tx) => {
    const user = tx.select().from(endUsers).where(eq(endUsers.id, endUserId)).get();
    if (!user) return;
    deleteAllUserCalendars(user.applicationId, user.externalId);
    tx.delete(calendarAccounts).where(eq(calendarAccounts.endUserId, endUserId)).run();
    tx.delete(oauthStates).where(eq(oauthStates.endUserId, endUserId)).run();
    tx.update(calendarCleanups).set({ phase: "completed", completedAt: new Date(), failure: null, nextAttemptAt: null })
      .where(identity).run();
  }, { behavior: "immediate" });
}

export async function processCalendarCleanups(): Promise<void> {
  const pending = db.select({ id: eventDeliveries.sourceEventId }).from(eventDeliveries)
    .innerJoin(calendarDestinations, eq(calendarDestinations.id, eventDeliveries.destinationId))
    .innerJoin(calendarAccounts, eq(calendarAccounts.id, calendarDestinations.accountId))
    .where(and(eq(calendarAccounts.endUserId, calendarCleanups.endUserId), eq(eventDeliveries.cleanupDeleted, false)));
  const jobs = db.select().from(calendarCleanups).where(and(
    ne(calendarCleanups.phase, "completed"), lte(calendarCleanups.nextAttemptAt, new Date()), notExists(pending),
  )).orderBy(calendarCleanups.nextAttemptAt).limit(20).all();

  for (const job of jobs) {
    if (job.phase === "deleting") {
      try { await stopWatches(job.endUserId); }
      catch (error) { retry(job, "watch_cleanup", error); continue; }
      db.update(calendarCleanups).set({ phase: "revoking", failure: null })
        .where(eq(calendarCleanups.endUserId, job.endUserId)).run();
    }
    await finishCleanup(job);
  }
}
