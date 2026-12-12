import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, lte } from "drizzle-orm";
import { env } from "../config/env.js";
import { db } from "../db/client.js";
import { oauthStates } from "../db/schema/index.js";

export type OAuthProvider = "google" | "microsoft";

const STATE_TTL_MS = 10 * 60_000;

export function oauthCallbackUri(provider: OAuthProvider): string {
  return `${env.PUBLIC_BASE_URL.replace(/\/+$/, "")}/v1/auth/${provider}/callback`;
}

export function createOAuthState(endUserId: string, provider: OAuthProvider, redirectUri: string) {
  const state = randomBytes(32).toString("base64url");
  const codeVerifier = randomBytes(32).toString("base64url");
  const now = new Date();
  db.transaction((tx) => {
    tx.delete(oauthStates).where(lte(oauthStates.expiresAt, now)).run();
    tx.insert(oauthStates).values({
      stateHash: createHash("sha256").update(state).digest("hex"),
      endUserId,
      provider,
      redirectUri,
      codeVerifier,
      expiresAt: new Date(now.getTime() + STATE_TTL_MS),
    }).run();
  });
  return {
    state,
    codeChallenge: createHash("sha256").update(codeVerifier).digest("base64url"),
  };
}

export function consumeOAuthState(state: string, provider: OAuthProvider) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(state)) return undefined;

  return db.delete(oauthStates)
    .where(and(
      eq(oauthStates.stateHash, createHash("sha256").update(state).digest("hex")),
      eq(oauthStates.provider, provider),
      gt(oauthStates.expiresAt, new Date()),
    ))
    .returning({
      endUserId: oauthStates.endUserId,
      redirectUri: oauthStates.redirectUri,
      codeVerifier: oauthStates.codeVerifier,
    })
    .get();
}
