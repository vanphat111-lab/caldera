import { colorPalette, nearestColor, parseCssColor } from "../colors.js";
import { providerStatus } from "../errors.js";
import type { ProviderContext } from "../types.js";
import { graphFetch, graphFetchAll } from "./graphFetch.js";

// Reference swatches for the documented Outlook presets. Rendering varies by client.
const presets = [
  ["Red", "#ff0000"], ["Orange", "#ffa500"], ["Brown", "#a52a2a"], ["Yellow", "#ffff00"],
  ["Green", "#50a040"], ["Teal", "#008a8a"], ["Olive", "#808000"], ["Blue", "#4169e1"],
  ["Purple", "#800080"], ["Cranberry", "#cf3970"], ["Steel", "#778899"], ["Dark steel", "#465466"],
  ["Gray", "#808080"], ["Dark gray", "#505050"], ["Black", "#000000"], ["Dark red", "#8b0000"],
  ["Dark orange", "#c86000"], ["Dark brown", "#654321"], ["Dark yellow", "#ab8700"],
  ["Dark green", "#006400"], ["Dark teal", "#004d4d"], ["Dark olive", "#556b2f"],
  ["Dark blue", "#00008b"], ["Dark purple", "#4b0082"], ["Dark cranberry", "#802044"],
] as const;
const palette = colorPalette(Object.fromEntries(presets.map(([name, hex]) => [name, hex])));
const categoryNames = new Set(presets.map(([name]) => `Caldera ${name}`));

export function outlookEventColor(input?: string): { displayName: string; color: string } | undefined {
  const color = parseCssColor(input);
  if (!color) return undefined;
  const uthColors: Record<string, string> = {
    "65,105,225": "Blue", "220,20,60": "Red", "255,140,0": "Orange",
  };
  const name = uthColors[color.join(",")] ?? nearestColor(color, palette);
  if (!name) return undefined;
  return { displayName: `Caldera ${name}`, color: `preset${presets.findIndex(([label]) => label === name)}` };
}

export function setOutlookEventColor(categories: string[], chosen: string | null): string[] {
  const remaining = categories.filter((category) => !categoryNames.has(category));
  return chosen ? [...remaining, chosen] : remaining;
}

const path = "/me/outlook/masterCategories";
const knownCategories = new Map<string, number>();
const ttl = 10 * 60_000;

export async function resolveOutlookEventColor(ctx: ProviderContext, input?: string): Promise<string | null | undefined> {
  const canCreateCategory = ctx.scopes?.some((scope) =>
    scope.toLowerCase().split("/").at(-1) === "mailboxsettings.readwrite");
  if (!canCreateCategory) return undefined;

  const category = outlookEventColor(input);
  if (!category) return null;
  const key = `${ctx.calendarAccountId}:${category.displayName}`;
  if ((knownCategories.get(key) ?? 0) > Date.now()) return category.displayName;

  const exists = async () => {
    const categories = await graphFetchAll<{ displayName: string }>(ctx, path, { signal: AbortSignal.timeout(10_000) });
    return categories.some(({ displayName }) => displayName === category.displayName);
  };
  try {
    if (!await exists()) {
      try {
        await graphFetch(ctx, path, {
          method: "POST",
          body: JSON.stringify(category),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (error) {
        if (![400, 409].includes(providerStatus(error) ?? 0) || !await exists()) throw error;
      }
    }
    if (knownCategories.size >= 512) {
      const earliest = knownCategories.keys().next().value;
      if (earliest !== undefined) knownCategories.delete(earliest);
    }
    knownCategories.set(key, Date.now() + ttl);
    return category.displayName;
  } catch {
    // Color is optional even if mailbox settings are unavailable.
    return undefined;
  }
}
