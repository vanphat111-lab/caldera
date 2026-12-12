import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { deliveryStatus, disableDestination, listDestinations, receiveEventBatch, setDestination } from "../services/eventDelivery.js";
import { calendarCleanupStatus, requestCalendarCleanup } from "../services/calendarCleanup.js";

const identifier = z.string().min(1).max(128);
const destinationParams = z.object({ accountId: identifier });
const batchParams = z.object({
  source: identifier.regex(/^[a-zA-Z0-9_-]+$/),
  batchId: identifier,
});
const day = z.object({ date: z.string().date() }).strict();
const timed = z.object({
  dateTime: z.string().datetime({ offset: true }).refine((value) => Number.isFinite(Date.parse(value)))
    .transform((value) => new Date(value).toISOString()),
  timeZone: z.string().min(1).max(128).refine((zone) => {
    try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; }
    catch { return false; }
  }),
}).strict();

const eventSchema = z.object({
  title: z.string().trim().min(1).max(500),
  description: z.string().max(4000).optional(),
  location: z.object({ displayName: z.string().max(500) }).optional(),
  start: z.union([day, timed]),
  end: z.union([day, timed]).optional(),
  transparency: z.enum(["opaque", "transparent"]).optional(),
  color: z.string().max(128).optional(),
  sourceUrl: z.string().max(2000).url().refine((value) => /^https?:\/\//i.test(value)).optional(),
}).refine(({ start, end }) => {
  if (end === undefined) return true;
  if ("date" in start) return "date" in end && end.date > start.date;
  return "dateTime" in end && Date.parse(end.dateTime) > Date.parse(start.dateTime);
}, { message: "start and end need the same date type and end must be after start" });

const identity = { uid: z.string().min(1).max(255), version: z.number().int().safe().positive() };
const batchSchema = z.object({
  changes: z.array(z.discriminatedUnion("operation", [
    z.object({ ...identity, operation: z.literal("upsert"), event: eventSchema }).strict(),
    z.object({ ...identity, operation: z.literal("delete") }).strict(),
  ])).min(1).max(100),
}).strict().refine(({ changes }) => new Set(changes.map(({ uid }) => uid)).size === changes.length);

export async function eventDeliveryRoutes(app: FastifyInstance) {
  const cleanupStatusPath = "/v1/sync/calendars/cleanup";
  app.delete("/v1/sync/calendars", {
    config: { skipIdempotency: true },
    schema: { tags: ["Sync"], summary: "Delete the user's synced events and disconnect providers" },
  }, async (req, reply) => {
    const cleanup = requestCalendarCleanup(req.endUserId);
    return reply.header("Location", cleanupStatusPath)
      .code(cleanup.status === "completed" ? 200 : 202).send(cleanup);
  });
  app.get(cleanupStatusPath, {
    schema: { tags: ["Sync"], summary: "Get the user's calendar cleanup status" },
  }, async (req, reply) => reply.header("Cache-Control", "no-store").send(calendarCleanupStatus(req.endUserId)));

  app.get("/v1/sync/destinations", async (req) => ({
    destinations: listDestinations(req.endUserId),
    deliveries: deliveryStatus(req.endUserId),
  }));

  const destinationOptions = { config: { skipIdempotency: true } };
  app.put("/v1/sync/destinations/:accountId", destinationOptions, async (req, reply) => {
    const params = destinationParams.safeParse(req.params);
    const body = z.object({ calendar_id: z.string().min(1).max(2048) }).strict().safeParse(req.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: "Invalid destination" });
    return setDestination(req.endUserId, params.data.accountId, body.data.calendar_id);
  });

  app.delete("/v1/sync/destinations/:accountId", destinationOptions, async (req, reply) => {
    const params = destinationParams.safeParse(req.params);
    if (!params.success) return reply.code(400).send({ error: "Invalid account ID" });
    disableDestination(req.endUserId, params.data.accountId);
    return reply.code(204).send();
  });

  app.put("/v1/sync/sources/:source/batches/:batchId", {
    config: { skipIdempotency: true },
  }, async (req, reply) => {
    const params = batchParams.safeParse(req.params);
    const body = batchSchema.safeParse(req.body);
    if (!params.success || !body.success) return reply.code(400).send({
      error: "Invalid event batch",
      ...(body.success ? {} : { issues: body.error.issues }),
    });
    const { source, batchId } = params.data;
    return reply.code(202).send(receiveEventBatch(req.endUserId, source, batchId, body.data.changes));
  });
}
