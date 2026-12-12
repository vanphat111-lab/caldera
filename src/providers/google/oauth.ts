import { env } from "../../config/env.js";
import { decrypt } from "../../crypto/encryption.js";
import { z } from "zod";
import { oauthCallbackUri } from "../../services/oauthState.js";
import { CalendarProviderError } from "../errors.js";

const SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/calendar",
  "https://www.googleapis.com/auth/calendar.events",
].join(" ");

export async function revokeGoogleToken(token: string): Promise<"revoked" | "already_revoked"> {
  const response = await fetch("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    body: new URLSearchParams({ token }),
    signal: AbortSignal.timeout(20_000),
    redirect: "error",
  });
  if (response.ok) return "revoked";
  if (response.status === 400) {
    const data: unknown = await response.json().catch(() => undefined);
    if (data && typeof data === "object" && "error" in data && data.error === "invalid_token") {
      return "already_revoked";
    }
  }
  throw new CalendarProviderError("Google token revocation failed", "google", response.status);
}

export function buildAuthUrl({ state, codeChallenge }: { state: string; codeChallenge: string }): string {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", env.GOOGLE_CLIENT_ID!);
  url.searchParams.set("redirect_uri", oauthCallbackUri("google"));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", SCOPES);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export async function exchangeCode(code: string, codeVerifier: string): Promise<{
  accessToken: string;
  refreshToken?: string;
  expiresAt: Date;
  email?: string;
  providerAccountId: string;
  scopes: string[];
}> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: oauthCallbackUri("google"),
      grant_type: "authorization_code",
      code_verifier: codeVerifier,
    }),
  });
  if (!res.ok) throw new Error("Google token exchange failed");
  const data = z.object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().positive(),
    scope: z.string().optional(),
  }).parse(await res.json());

  const info = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
    headers: { Authorization: `Bearer ${data.access_token}` },
  });
  if (!info.ok) throw new Error("Google account lookup failed");
  const profile = z.object({ sub: z.string().min(1), email: z.string().optional() }).parse(await info.json());

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: new Date(Date.now() + data.expires_in * 1000),
    email: profile.email,
    providerAccountId: profile.sub,
    scopes: data.scope?.split(/\s+/).filter(Boolean) ?? [],
  };
}

export async function refreshAccessToken(encryptedRefreshToken: string): Promise<{
  accessToken: string;
  expiresAt: Date;
  newRefreshToken?: string;
}> {
  const refreshToken = decrypt(encryptedRefreshToken);
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) throw new Error(`Google token refresh failed: ${await res.text()}`);
  const data = await res.json() as {
    access_token: string;
    expires_in: number;
    refresh_token?: string;
  };
  return {
    accessToken: data.access_token,
    expiresAt: new Date(Date.now() + data.expires_in * 1000),
    ...(data.refresh_token ? { newRefreshToken: data.refresh_token } : {}),
  };
}
