import type { FastifyInstance } from "fastify";
import { z } from "zod";
import * as googleOAuth from "../../providers/google/oauth.js";
import * as msOAuth from "../../providers/microsoft/oauth.js";
import { saveConnectedAccount } from "../../services/accounts.js";
import { consumeOAuthState } from "../../services/oauthState.js";
import { cleanupConflict, cleanupPhase, cleanupRequestTime } from "../../services/calendarCleanupState.js";

const paramsSchema = z.object({ provider: z.enum(["google", "microsoft"]) });
const querySchema = z.object({
  state: z.string().min(1),
  code: z.string().min(1).optional(),
  error: z.string().min(1).optional(),
});

export async function authCallbackRoutes(app: FastifyInstance) {
  app.get("/auth/:provider/callback", {
    config: { oauthCallback: true },
    logLevel: "silent",
  }, async (req, reply) => {
    reply.header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer");
    const params = paramsSchema.safeParse(req.params);
    const query = querySchema.safeParse(req.query);
    if (!params.success || !query.success || (!query.data.code && !query.data.error)) {
      return reply.code(400).send({ error: "Invalid OAuth callback" });
    }

    const { provider } = params.data;
    const { state, code, error } = query.data;
    const connection = consumeOAuthState(state, provider);
    if (!connection) {
      return reply.code(400).send({ error: "Invalid or expired OAuth state" });
    }
    if (error || !code) {
      return reply.code(400).send({ error: "OAuth authorization was not completed" });
    }

    const phase = cleanupPhase(connection.endUserId);
    if (phase === "revoking") throw cleanupConflict();
    const cleanupAt = cleanupRequestTime(connection.endUserId);

    const oauth = provider === "google" ? googleOAuth : msOAuth;
    const tokens = await oauth.exchangeCode(code, connection.codeVerifier).catch(() => undefined);
    if (!tokens) {
      return reply.code(502).send({ error: "OAuth provider could not complete the connection" });
    }

    if (phase !== cleanupPhase(connection.endUserId) || cleanupAt !== cleanupRequestTime(connection.endUserId)) {
      throw cleanupConflict();
    }

    const accountId = saveConnectedAccount(connection.endUserId, { provider, ...tokens });
    const redirectUrl = new URL(connection.redirectUri);
    redirectUrl.searchParams.set("account_id", accountId);
    return reply.redirect(redirectUrl.href);
  });
}
