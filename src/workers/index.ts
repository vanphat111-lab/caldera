import { logger } from "../lib/logger.js";
import { runTokenRefresh } from "./tokenRefresh.js";
import { renewExpiringWatches } from "./watchRenew.js";
import { pollCalDAVAccounts } from "./calDavPoll.js";
import { dispatchPendingWebhooks } from "./outboundWebhookDispatcher.js";
import { dispatchEventDeliveries } from "./eventDelivery.js";
import { processCalendarCleanups } from "../services/calendarCleanup.js";

function startTask(name: string, intervalMs: number, run: () => Promise<void>) {
  let timer: ReturnType<typeof setTimeout>;
  let stopped = false;
  let running: Promise<void> | undefined;

  const tick = () => {
    running = run()
      .catch((err) => logger.error({ err, task: name }, "Background task failed"))
      .finally(() => {
        running = undefined;
        if (!stopped) timer = setTimeout(tick, intervalMs);
      });
  };

  timer = setTimeout(tick, 0);

  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}

export function startWorkers(): () => Promise<void> {
  const tasks = [
    startTask("event-delivery", 1_000, dispatchEventDeliveries),
    startTask("calendar-cleanup", 1_000, processCalendarCleanups),
    startTask("token-refresh", 60_000, runTokenRefresh),
    startTask("watch-renew", 300_000, renewExpiringWatches),
    startTask("caldav-poll", 60_000, pollCalDAVAccounts),
    startTask("webhook-dispatch", 60_000, dispatchPendingWebhooks),
  ];

  return async () => {
    await Promise.all(tasks.map((stop) => stop()));
  };
}
