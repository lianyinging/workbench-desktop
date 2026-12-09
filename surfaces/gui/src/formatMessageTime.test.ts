import { describe, expect, it } from "vitest";
import { formatClockHm, formatMessageTime } from "./formatMessageTime";

function sec(y: number, m: number, d: number, hh = 15, mm = 5): number {
  return Math.floor(new Date(y, m - 1, d, hh, mm, 0).getTime() / 1000);
}

describe("formatMessageTime", () => {
  const now = new Date(2026, 11, 8, 16, 0, 0); // 2026-12-08 local

  it("formats today as HH:mm", () => {
    expect(formatMessageTime(sec(2026, 12, 8, 15, 5), { now, locale: "zh" })).toBe("15:05");
  });

  it("formats yesterday", () => {
    expect(formatMessageTime(sec(2026, 12, 7, 9, 3), { now, locale: "zh" })).toBe("昨天 09:03");
    expect(formatMessageTime(sec(2026, 12, 7, 9, 3), { now, locale: "en" })).toBe("Yesterday 09:03");
  });

  it("formats the day before yesterday", () => {
    expect(formatMessageTime(sec(2026, 12, 6, 21, 40), { now, locale: "zh" })).toBe("前天 21:40");
  });

  it("formats older same-year dates as M月D日", () => {
    expect(formatMessageTime(sec(2026, 11, 1, 8, 0), { now, locale: "zh" })).toBe("11月1日 08:00");
  });

  it("formats other-year dates as YY年M月D日", () => {
    expect(formatMessageTime(sec(2025, 3, 4, 12, 8), { now, locale: "zh" })).toBe("25年3月4日 12:08");
  });
});

describe("formatClockHm", () => {
  it("zero-pads", () => {
    expect(formatClockHm(new Date(2026, 0, 1, 3, 5))).toBe("03:05");
  });
});
