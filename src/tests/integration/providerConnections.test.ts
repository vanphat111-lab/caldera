import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  setGoogleCredentials: vi.fn(),
  appleCredentials: vi.fn(),
}));

vi.mock("googleapis", () => ({
  google: {
    auth: { OAuth2: class { setCredentials = sdk.setGoogleCredentials; } },
    calendar: () => ({
      calendarList: {
        list: async () => ({ data: { items: [{ id: "team", summary: "Google calendar" }] } }),
      },
    }),
  },
}));

vi.mock("tsdav", async (importOriginal) => ({
  ...await importOriginal<typeof import("tsdav")>(),
  DAVClient: class {
    constructor(options: { credentials: { username: string; password: string } }) {
      sdk.appleCredentials(options.credentials);
    }
    async login() {}
    async fetchCalendars(options?: { projectedProps?: Record<string, boolean> }) {
      const calendars = [
        {
          url: "https://caldav.icloud.com/calendars/test/",
          displayName: "Apple calendar",
          projectedProps: { currentUserPrivilegeSet: { privilege: [{ read: {} }, { write: {} }] } },
        },
        {
          url: "https://caldav.icloud.com/calendars/shared/",
          displayName: "Shared calendar",
          projectedProps: { currentUserPrivilegeSet: { privilege: { read: {} } } },
        },
        { url: "https://caldav.icloud.com/calendars/unknown/", displayName: "Unverified calendar" },
      ];
      return options?.projectedProps?.currentUserPrivilegeSet ? calendars
        : calendars.map(({ url, displayName }) => ({ url, displayName }));
    }
  },
}));

describe("provider connections", () => {
  let app: FastifyInstance;
  let apiKey: string;
  let sqlite: typeof import("../../db/client.js").sqlite;
  let decrypt: typeof import("../../crypto/encryption.js").decrypt;

  const headers = (user: string) => ({
    authorization: `Bearer ${apiKey}`,
    "x-end-user-id": user,
  });

  async function startGoogle(user: string) {
    const response = await app.inject({
      method: "GET",
      url: "/v1/auth/google/url",
      headers: headers(user),
      query: { redirect_uri: "https://uth.example.test/done" },
    });
    expect(response.statusCode).toBe(200);
    const authorization = new URL(response.json().url);
    expect(authorization.searchParams.get("redirect_uri")).toBe("https://caldera.example.test/v1/auth/google/callback");
    expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
    return {
      state: authorization.searchParams.get("state")!,
      codeChallenge: authorization.searchParams.get("code_challenge"),
    };
  }

  beforeAll(async () => {
    vi.stubEnv("DATABASE_PATH", ":memory:");
    vi.stubEnv("CALDERA_ENCRYPTION_KEY", "1".repeat(64));
    vi.stubEnv("STATE_HMAC_SECRET", "2".repeat(64));
    vi.stubEnv("PUBLIC_BASE_URL", "https://caldera.example.test/");
    vi.stubEnv("GOOGLE_CLIENT_ID", "client-fixture");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "secret-fixture");
    vi.stubEnv("MICROSOFT_CLIENT_ID", "microsoft-fixture");
    vi.stubEnv("MICROSOFT_CLIENT_SECRET", "microsoft-secret-fixture");
    vi.stubEnv("MICROSOFT_TENANT", "common");
    vi.stubEnv("LOG_LEVEL", "error");

    const { buildApp } = await import("../../app.js");
    const { createApplication } = await import("../../services/auth.js");
    ({ sqlite } = await import("../../db/client.js"));
    ({ decrypt } = await import("../../crypto/encryption.js"));
    apiKey = (await createApplication("UTH", "uth@example.test")).apiKeyPlaintext;
    app = await buildApp();
  });

  afterAll(async () => {
    await app?.close();
    sqlite?.close();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("binds Google state to a user and provider and exchanges each state once with PKCE", async () => {
    const owner = await startGoogle("an");
    const second = await startGoogle("binh");
    const reconnect = await startGoogle("an");
    const challenges = new Map([
      ["owner-code", owner.codeChallenge],
      ["second-code", second.codeChallenge],
      ["reconnect-code", reconnect.codeChallenge],
    ]);
    const fetchProvider = vi.fn(async (url: string, options: RequestInit) => {
      if (url === "https://oauth2.googleapis.com/token") {
        const body = options.body as URLSearchParams;
        const code = body.get("code")!;
        expect(createHash("sha256").update(body.get("code_verifier")!).digest("base64url"))
          .toBe(challenges.get(code));
        expect(body.get("redirect_uri")).toBe("https://caldera.example.test/v1/auth/google/callback");
        return Response.json({
          access_token: `access-${code}`,
          ...(code === "reconnect-code" ? {} : { refresh_token: `refresh-${code}` }),
          expires_in: 3600, scope: "calendar",
        });
      }
      expect(url).toBe("https://www.googleapis.com/oauth2/v3/userinfo");
      return Response.json({ sub: "same-provider-account", email: "fixture@example.test" });
    });
    vi.stubGlobal("fetch", fetchProvider);

    const callback = (provider: string, state: string, code: string) => app.inject({
      method: "GET", url: `/v1/auth/${provider}/callback`, query: { state, code },
    });
    const mismatch = await app.inject({
      method: "GET", url: "/v1/auth/google/url", headers: headers("an"),
      query: { end_user_id: "binh", redirect_uri: "https://uth.example.test/done" },
    });
    expect(mismatch.statusCode).toBe(400);
    expect((await callback("microsoft", owner.state, "owner-code")).statusCode).toBe(400);
    expect(fetchProvider).not.toHaveBeenCalled();
    const expired = await startGoogle("an");
    sqlite.prepare("UPDATE oauth_states SET expires_at = 0 WHERE state_hash = ?")
      .run(createHash("sha256").update(expired.state).digest("hex"));
    expect((await callback("google", expired.state, "owner-code")).statusCode).toBe(400);
    expect(fetchProvider).not.toHaveBeenCalled();

    const first = await callback("google", owner.state, "owner-code");
    const other = await callback("google", second.state, "second-code");
    const again = await callback("google", reconnect.state, "reconnect-code");
    expect(first.statusCode).toBe(302);
    expect(other.statusCode).toBe(302);
    expect(again.statusCode).toBe(302);
    const accountId = new URL(first.headers.location!).searchParams.get("account_id")!;
    expect(again.headers.location).toBe(first.headers.location);
    expect(other.headers.location).not.toBe(first.headers.location);
    expect((await callback("google", owner.state, "owner-code")).statusCode).toBe(400);
    expect(fetchProvider).toHaveBeenCalledTimes(6);

    const stored = sqlite.prepare("SELECT access_token_enc, refresh_token_enc FROM calendar_accounts WHERE id = ?")
      .get(accountId) as { access_token_enc: string; refresh_token_enc: string };
    expect(decrypt(stored.access_token_enc)).toBe("access-reconnect-code");
    expect(decrypt(stored.refresh_token_enc)).toBe("refresh-owner-code");
    const list = (user: string) => app.inject({
      method: "GET", url: "/v1/calendars", headers: headers(user), query: { account_id: accountId },
    });
    const calendarList = await list("an");
    expect(calendarList.statusCode).toBe(200);
    expect(calendarList.json().calendars[0].name).toBe("Google calendar");
    expect(sdk.setGoogleCredentials).toHaveBeenCalledWith({ access_token: "access-reconnect-code" });
    expect((await list("binh")).statusCode).toBe(404);
  });

  it("connects and reconnects iCloud with the plaintext credential used only by the adapter", async () => {
    const connect = (payload: Record<string, string>) => app.inject({
      method: "POST", url: "/v1/auth/apple/connect", payload,
      headers: { ...headers("an"), "idempotency-key": "same-connection-key" },
    });
    const first = await connect({ email: "An@icloud.com", appSpecificPassword: "password-first" });
    const again = await connect({ email: "an@icloud.com", app_specific_password: "password-new" });
    expect(first.statusCode).toBe(200);
    expect(again.statusCode).toBe(200);
    const accountId = first.json().account_id;
    expect(again.json().account_id).toBe(accountId);

    const list = await app.inject({
      method: "GET", url: "/v1/calendars", headers: headers("an"), query: { account_id: accountId },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().calendars[0].name).toBe("Apple calendar");
    expect(sdk.appleCredentials).toHaveBeenLastCalledWith({
      username: "an@icloud.com", password: "password-new",
    });
    const stored = sqlite.prepare("SELECT access_token_enc FROM calendar_accounts WHERE id = ?")
      .get(accountId) as { access_token_enc: string };
    expect(decrypt(stored.access_token_enc)).toBe("password-new");
  });

  it("enables an iCloud destination only when CalDAV reports write privileges", async () => {
    const account = await app.inject({
      method: "POST", url: "/v1/auth/apple/connect", headers: headers("acl-user"),
      payload: { email: "acl@icloud.com", appSpecificPassword: "fixture-password" },
    });
    expect(account.statusCode).toBe(200);
    const accountId = account.json().account_id;
    const list = await app.inject({
      method: "GET", url: "/v1/calendars", headers: headers("acl-user"), query: { account_id: accountId },
    });
    expect(list.json().calendars).toMatchObject([
      { readOnly: false, writeAccess: "granted" },
      { readOnly: true, writeAccess: "denied" },
      { readOnly: true, writeAccess: "unknown" },
    ]);
    const select = (path: string) => app.inject({
      method: "PUT", url: `/v1/sync/destinations/${accountId}`, headers: headers("acl-user"),
      payload: { calendar_id: `https://caldav.icloud.com/calendars/${path}/` },
    });
    expect((await select("test")).statusCode).toBe(200);
    const denied = await select("shared");
    expect(denied.statusCode).toBe(422);
    expect(denied.json().message).toBe("Calendar is read-only");
    const unknown = await select("unknown");
    expect(unknown.statusCode).toBe(422);
    expect(unknown.json().message).toBe("Calendar write access could not be verified");
    expect((await select("missing")).statusCode).toBe(404);

    const configured = await app.inject({
      method: "GET", url: "/v1/sync/destinations", headers: headers("acl-user"),
    });
    expect(configured.json().destinations).toMatchObject([
      { calendarId: "https://caldav.icloud.com/calendars/test/", enabled: true },
    ]);
  });

  it("reuses the local ID of an existing iCloud connection after verifying credentials", async () => {
    const { createApplication, resolveEndUser } = await import("../../services/auth.js");
    const legacyApp = await createApplication("Legacy", "legacy@example.test");
    const userId = await resolveEndUser(legacyApp.applicationId, "legacy-user");
    sqlite.prepare("INSERT INTO calendar_accounts (id, end_user_id, provider, email) VALUES (?, ?, ?, ?)")
      .run("legacy-apple-connection", userId, "apple", "Legacy@icloud.com");

    const response = await app.inject({
      method: "POST", url: "/auth/apple/connect",
      headers: { authorization: `Bearer ${legacyApp.apiKeyPlaintext}`, "x-end-user-id": "legacy-user" },
      payload: { email: "legacy@icloud.com", appSpecificPassword: "fixture-password" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().account_id).toBe("legacy-apple-connection");
  });

  it("keeps the shared OAuth callback and calendar lookup working for Microsoft", async () => {
    const start = await app.inject({
      method: "GET", url: "/v1/auth/microsoft/url", headers: headers("an"),
      query: { redirect_uri: "https://uth.example.test/done" },
    });
    expect(start.statusCode).toBe(200);
    const authorization = new URL(start.json().url);
    expect(authorization.searchParams.get("redirect_uri")).toBe("https://caldera.example.test/v1/auth/microsoft/callback");
    vi.stubGlobal("fetch", vi.fn(async (url: string, options: RequestInit) => {
      if (url.endsWith("/token")) {
        const verifier = (options.body as URLSearchParams).get("code_verifier")!;
        expect(createHash("sha256").update(verifier).digest("base64url"))
          .toBe(authorization.searchParams.get("code_challenge"));
        return Response.json({ access_token: "microsoft-access", refresh_token: "microsoft-refresh", expires_in: 3600 });
      }
      expect(new Headers(options.headers).get("authorization")).toBe("Bearer microsoft-access");
      return url.includes("/me/calendars")
        ? Response.json({ value: [{ id: "calendar", name: "Outlook calendar" }] })
        : Response.json({ id: "microsoft-account", mail: null });
    }));
    const callback = await app.inject({
      method: "GET", url: "/v1/auth/microsoft/callback",
      query: { state: authorization.searchParams.get("state")!, code: "microsoft-code" },
    });
    expect(callback.statusCode).toBe(302);
    const accountId = new URL(callback.headers.location!).searchParams.get("account_id")!;
    const list = await app.inject({
      method: "GET", url: "/v1/calendars", headers: headers("an"), query: { account_id: accountId },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().calendars[0].name).toBe("Outlook calendar");
  });
});
