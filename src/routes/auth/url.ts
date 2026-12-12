import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { env } from "../../config/env.js";
import * as googleOAuth from "../../providers/google/oauth.js";
import * as msOAuth from "../../providers/microsoft/oauth.js";
import { createOAuthState } from "../../services/oauthState.js";
import { cleanupConflict, cleanupPhase } from "../../services/calendarCleanupState.js";

const paramsSchema = z.object({ provider: z.enum(["google", "microsoft"]) });
const querySchema = z.object({
  end_user_id: z.string().min(1).optional(),
  redirect_uri: z.string().url(),
});
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

export async function authUrlRoutes(app: FastifyInstance) {
  app.get("/auth/:provider/url", {
    schema: {
      tags: ["Auth"],
      summary: "Get OAuth authorization URL for a provider",
      params: {
        type: "object",
        properties: { provider: { type: "string", enum: ["google", "microsoft"] } },
        required: ["provider"],
      },
      querystring: {
        type: "object",
        properties: { end_user_id: { type: "string" }, redirect_uri: { type: "string" } },
        required: ["redirect_uri"],
      },
    },
  }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const params = paramsSchema.safeParse(req.params);
    const query = querySchema.safeParse(req.query);
    if (!params.success || !query.success) {
      return reply.code(400).send({ error: "Invalid OAuth request" });
    }
    const { provider } = params.data;
    const { end_user_id: requestedUser, redirect_uri: redirectUri } = query.data;
    if (requestedUser !== undefined && requestedUser !== req.headers["x-end-user-id"]) {
      return reply.code(400).send({ error: "end_user_id must match X-End-User-Id" });
    }

    const redirect = new URL(redirectUri);
    const allowedScheme = redirect.protocol === "https:" ||
      (redirect.protocol === "http:" && loopbackHosts.has(redirect.hostname));
    if (!allowedScheme || redirect.username || redirect.password) {
      return reply.code(400).send({ error: "Invalid OAuth redirect URI" });
    }

    const configured = provider === "google"
      ? env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      : env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET;
    if (!configured) {
      return reply.code(503).send({ error: "OAuth provider is not configured" });
    }

    const oauth = provider === "google" ? googleOAuth : msOAuth;
    if (cleanupPhase(req.endUserId) === "revoking") throw cleanupConflict();
    const authorization = createOAuthState(req.endUserId, provider, redirect.href);
    return reply.send({ url: oauth.buildAuthUrl(authorization), provider });
  });
}
