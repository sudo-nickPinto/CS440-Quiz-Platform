import { describe, expect, it } from "vitest";
import { formatDateTime } from "./formatDate";

describe("formatDateTime", () => {
  it("uses a short month, the year and no seconds", () => {
    const text = formatDateTime("2026-11-22T22:13:17");
    expect(text).toMatch(/Nov/);
    expect(text).toMatch(/2026/);
    expect(text).not.toMatch(/:17/);
  });

  it("falls back for missing or bad values", () => {
    expect(formatDateTime(null)).toBe("—");
    expect(formatDateTime("nope", "Date unavailable")).toBe("Date unavailable");
  });
});
