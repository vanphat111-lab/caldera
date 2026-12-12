import { colorPalette, nearestColor, parseCssColor } from "../colors.js";

// Background swatches from the Google Calendar event color palette.
const palette = colorPalette({
  "1": "#a4bdfc", "2": "#7ae7bf", "3": "#dbadff", "4": "#ff887c",
  "5": "#fbd75b", "6": "#ffb878", "7": "#46d6db", "8": "#e1e1e1",
  "9": "#5484ed", "10": "#51b749", "11": "#dc2127",
});

export function googleEventColor(input?: string): string | undefined {
  const explicitId = typeof input === "string" ? /^(?:colorId:)?([1-9]|1[01])$/.exec(input.trim())?.[1] : undefined;
  if (explicitId) return explicitId;
  const color = parseCssColor(input);
  if (!color) return undefined;

  // Keep the color families of the UTH schedule, suspended classes, and deadlines.
  switch (color.join(",")) {
    case "65,105,225": return "9";
    case "220,20,60": return "11";
    case "255,140,0": return "6";
    default: return nearestColor(color, palette);
  }
}
