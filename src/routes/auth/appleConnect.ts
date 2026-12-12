import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { makeCalDAVClient } from "../../providers/caldav/client.js";
import { saveConnectedAccount } from "../../services/accounts.js";
import { cleanupConflict, cleanupPhase, cleanupRequestTime } from "../../services/calendarCleanupState.js";

const serverUrl = "https://caldav.icloud.com";
const bodySchema = z.object({
  email: z.string().email(),
  appSpecificPassword: z.string().min(1).optional(),
  app_specific_password: z.string().min(1).optional(),
});

export async function appleConnectRoutes(app: FastifyInstance) {
  app.post("/auth/apple/connect", {
    config: { skipIdempotency: true },
    schema: {
      tags: ["Auth"],
      summary: "Connect an Apple iCloud calendar via app-specific password",
      body: {
        type: "object",
        properties: {
          email: { type: "string", format: "email" },
          appSpecificPassword: { type: "string", minLength: 1 },
          app_specific_password: { type: "string", minLength: 1 },
        },
        required: ["email"],
        anyOf: [{ required: ["appSpecificPassword"] }, { required: ["app_specific_password"] }],
      },
    },
  }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const body = bodySchema.safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({ error: "Invalid Apple connection request" });
    }
    const { email, appSpecificPassword, app_specific_password } = body.data;
    const password = appSpecificPassword ?? app_specific_password;
    if (!password || (appSpecificPassword && app_specific_password &&
      appSpecificPassword !== app_specific_password)) {
      return reply.code(400).send({ error: "Provide one app-specific password" });
    }

    const phase = cleanupPhase(req.endUserId);
    if (phase === "revoking") throw cleanupConflict();
    const cleanupAt = cleanupRequestTime(req.endUserId);
    const client = makeCalDAVClient({
      calendarAccountId: "",
      accessToken: password,
      email,
      caldavServerUrl: serverUrl,
    });
    try {
      await client.login();
      await client.fetchCalendars();
    } catch {
      return reply.code(401).send({ error: "Invalid Apple credentials" });
    }

    if (phase !== cleanupPhase(req.endUserId) || cleanupAt !== cleanupRequestTime(req.endUserId)) {
      throw cleanupConflict();
    }

    const accountId = saveConnectedAccount(req.endUserId, {
      provider: "apple",
      providerAccountId: email.toLowerCase(),
      email,
      accessToken: password,
      caldavServerUrl: serverUrl,
      scopes: ["caldav"],
    });

    return reply.send({ account_id: accountId });
  });
}
