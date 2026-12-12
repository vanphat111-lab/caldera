import { DAVClient } from "tsdav";
import type { ProviderContext } from "../types.js";

export function makeCalDAVClient(ctx: ProviderContext): DAVClient {
  return new DAVClient({
    serverUrl: ctx.caldavServerUrl ?? "https://caldav.icloud.com",
    credentials: {
      username: ctx.email ?? "",
      password: ctx.accessToken,
    },
    authMethod: "Basic",
    defaultAccountType: "caldav",
  });
}
