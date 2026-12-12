import { describe, expect, it } from "vitest";
import { parseCssColor } from "../../providers/colors.js";
import { caldavEventColor } from "../../providers/caldav/colors.js";
import { googleEventColor } from "../../providers/google/colors.js";
import { outlookEventColor } from "../../providers/microsoft/colors.js";

describe("event colors", () => {
  it.each([
    ["royalblue", "9", "preset7"],
    ["crimson", "11", "preset0"],
    ["darkorange", "6", "preset1"],
  ])("maps UTHCalendar's %s consistently to all providers", (color, google, outlook) => {
    expect(googleEventColor(color)).toBe(google);
    expect(caldavEventColor(color)).toBe(color);
    expect(outlookEventColor(color)?.color).toBe(outlook);
  });

  it("converts equivalent opaque CSS spellings and matches the palette", () => {
    expect(parseCssColor(" #F80 ")).toEqual([255, 136, 0]);
    expect(parseCssColor("#ff8800ff")).toEqual([255, 136, 0]);
    expect(parseCssColor("rgba(255, 136, 0, 1)")).toEqual([255, 136, 0]);
    expect(parseCssColor("rgb(100% 0% 0% / 100%)")).toEqual([255, 0, 0]);
    expect(parseCssColor("hsl(.5turn 100% 50%)")).toEqual([0, 255, 255]);
    expect(googleEventColor("rgb(84 132 237)")).toBe("9");
    expect(googleEventColor("colorId:7")).toBe("7");
    expect(caldavEventColor("#4169E1")).toBe("royalblue");
    expect(outlookEventColor("#dc143c")?.color).toBe("preset0");
  });

  it.each(["garbage", "transparent", "var(--calendar-color)", "currentColor", "#f808", "rgb(255 0 0 / 0.5)", "rgb(1 2 3 1)"])(
    "uses the default for unsupported or non-opaque color %s",
    (color) => {
      expect(googleEventColor(color)).toBeUndefined();
      expect(caldavEventColor(color)).toBeUndefined();
      expect(outlookEventColor(color)).toBeUndefined();
    },
  );
});
