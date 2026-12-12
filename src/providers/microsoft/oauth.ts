import { env } from "../../config/env.js";
import { decrypt } from "../../crypto/encryption.js";
import { z } from "zod";
import { oauthCallbackUri } from "../../services/oauthState.js";

const SCOPES = "openid offline_access User.Read Calendars.ReadWrite MailboxSettings.ReadWrite";

export function buildAuthUrl({ state, codeChallenge }: { state: string; codeChallenge: string }): string {
  const tenant = env.MICROSOFT_TENANT;
  const url = new URL(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`);
  url.searchParams.set("client_id", env.MICROSOFT_CLIENT_ID!);
  url.searchParams.set("redirect_uri", oauthCallbackUri("microsoft"));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", SCOPES);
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
  const tenant = env.MICROSOFT_TENANT ?? "common";
  const res = await fetch(
    `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: env.MICROSOFT_CLIENT_ID!,
        client_secret: env.MICROSOFT_CLIENT_SECRET!,
        redirect_uri: oauthCallbackUri("microsoft"),
        grant_type: "authorization_code",
        code_verifier: codeVerifier,
        scope: SCOPES,
      }),
    },
  );
  if (!res.ok) throw new Error("Microsoft token exchange failed");
  const data = z.object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().positive(),
    scope: z.string().optional(),
  }).parse(await res.json());

  const info = await fetch("https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName", {
    headers: { Authorization: `Bearer ${data.access_token}` },
  });
  if (!info.ok) throw new Error("Microsoft account lookup failed");
  const profile = z.object({ id: z.string().min(1), mail: z.string().nullish(), userPrincipalName: z.string().optional() }).parse(await info.json());

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: new Date(Date.now() + data.expires_in * 1000),
    email: profile.mail ?? profile.userPrincipalName,
    providerAccountId: profile.id,
    scopes: (data.scope ?? SCOPES).split(/\s+/).filter(Boolean),
  };
}

export async function refreshAccessToken(encryptedRefreshToken: string): Promise<{
  accessToken: string;
  expiresAt: Date;
}> {
  const refreshToken = decrypt(encryptedRefreshToken);
  const tenant = env.MICROSOFT_TENANT ?? "common";
  const res = await fetch(
    `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        refresh_token: refreshToken,
        client_id: env.MICROSOFT_CLIENT_ID!,
        client_secret: env.MICROSOFT_CLIENT_SECRET!,
        grant_type: "refresh_token",
      }),
    },
  );
  if (!res.ok) throw new Error(`Microsoft token refresh failed: ${await res.text()}`);
  const data = await res.json() as { access_token: string; expires_in: number };
  return {
    accessToken: data.access_token,
    expiresAt: new Date(Date.now() + data.expires_in * 1000),
  };
}
