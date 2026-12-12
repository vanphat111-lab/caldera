import namedColors from "color-name";

export type RgbColor = readonly [number, number, number];

const cssNumber = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i;

function number(value: string): number {
  return cssNumber.test(value) ? Number(value) : NaN;
}

function scaled(value: string, maximum: number, requirePercent = false): number {
  if (value.endsWith("%")) return number(value.slice(0, -1)) * maximum / 100;
  return requirePercent ? NaN : number(value);
}

function clamp(value: number, maximum: number) {
  return Math.max(0, Math.min(maximum, value));
}

function hslToRgb([angle, saturation, lightness]: [string, string, string]): RgbColor | undefined {
  const [, rawHue, unit = "deg"] = /^(.+?)(deg|grad|rad|turn)?$/.exec(angle) ?? [];
  if (rawHue === undefined) return undefined;
  const units: Record<string, number> = { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 };
  const hue = number(rawHue) * units[unit]!;
  const s = scaled(saturation, 1, true);
  const l = scaled(lightness, 1, true);
  if (![hue, s, l].every(Number.isFinite)) return undefined;

  const h = ((hue % 360) + 360) % 360 / 30;
  const light = clamp(l, 1);
  const chroma = clamp(s, 1) * Math.min(light, 1 - light);
  const channel = (n: number) => {
    const k = (n + h) % 12;
    return Math.round(255 * (light - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [channel(0), channel(8), channel(4)];
}

export function parseCssColor(input?: string): RgbColor | undefined {
  if (typeof input !== "string") return undefined;
  const value = input.trim().toLowerCase();
  if (Object.hasOwn(namedColors, value)) return namedColors[value];

  const hex = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(value)?.[1];
  if (hex) {
    const expanded = hex.length <= 4 ? [...hex].map((digit) => digit + digit).join("") : hex;
    if (expanded.length === 8 && expanded.slice(6) !== "ff") return undefined;
    return [
      parseInt(expanded.slice(0, 2), 16),
      parseInt(expanded.slice(2, 4), 16),
      parseInt(expanded.slice(4, 6), 16),
    ];
  }

  const [, type, args] = /^(rgba?|hsla?)\(([^()]+)\)$/.exec(value) ?? [];
  if (!type || !args) return undefined;

  const commaSeparated = args.includes(",");
  const [components, opacity, ...extra] = args.split("/");
  if (extra.length || (commaSeparated && opacity !== undefined)) return undefined;

  const parts = commaSeparated ? components!.split(",").map((part) => part.trim())
    : components!.trim().split(/\s+/);
  const alpha = commaSeparated && parts.length === 4 ? parts.pop() : opacity?.trim();
  if (parts.length !== 3) return undefined;
  if (alpha !== undefined) {
    const opacityValue = scaled(alpha, 1);
    if (!Number.isFinite(opacityValue) || opacityValue < 1) return undefined;
  }
  const [first, second, third] = parts as [string, string, string];
  if (type.startsWith("hsl")) return hslToRgb([first, second, third]);

  const channels = [scaled(first, 255), scaled(second, 255), scaled(third, 255)];
  if (!channels.every(Number.isFinite)) return undefined;
  return [
    Math.round(clamp(channels[0]!, 255)),
    Math.round(clamp(channels[1]!, 255)),
    Math.round(clamp(channels[2]!, 255)),
  ];
}

export function colorPalette(values: Record<string, string>): Record<string, RgbColor> {
  return Object.fromEntries(Object.entries(values).map(([key, color]) => [key, parseCssColor(color)!]));
}

export function nearestColor(color: RgbColor, palette: Record<string, RgbColor>): string | undefined {
  let distance = Infinity;
  let match: string | undefined;
  for (const [key, [red, green, blue]] of Object.entries(palette)) {
    const delta = (color[0] - red) ** 2 + (color[1] - green) ** 2 + (color[2] - blue) ** 2;
    if (delta < distance) {
      distance = delta;
      match = key;
    }
  }
  return match;
}
