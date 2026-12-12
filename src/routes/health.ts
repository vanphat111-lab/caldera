import type { FastifyInstance } from "fastify";
import { sqlite } from "../db/client.js";

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  app.get("/healthz", { logLevel: "silent" }, async (_req, reply) => {
    return reply.send({ status: "ok" });
  });

  app.get("/readyz", { logLevel: "silent" }, async (_req, reply) => {
    try {
      sqlite.prepare("SELECT 1 FROM applications LIMIT 1").get();
      return reply.send({ status: "ok", db: "connected" });
    } catch {
      return reply.status(503).send({ status: "error", db: "unavailable" });
    }
  });
}
