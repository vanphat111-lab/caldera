import namedColors from "color-name";
import { nearestColor, parseCssColor } from "../colors.js";

// RFC 7986 uses the CSS3 named palette.
const css3Colors = Object.fromEntries(Object.entries(namedColors).filter(([name]) => name !== "rebeccapurple"));

export function caldavEventColor(input?: string): string | undefined {
  const color = parseCssColor(input);
  if (!color) return undefined;
  const name = input?.trim().toLowerCase();
  if (name && Object.hasOwn(css3Colors, name)) return name;
  return nearestColor(color, css3Colors);
}
