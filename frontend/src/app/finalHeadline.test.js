import { describe, expect, it } from "vitest";
import { finalHeadline } from "./finalHeadline";

describe("finalHeadline", () => {
  it("matches the score", () => {
    expect(finalHeadline(4, 4)).toBe("Great job!");
    expect(finalHeadline(2, 4)).toBe("Nice work!");
    expect(finalHeadline(1, 4)).toBe("Good effort!");
    expect(finalHeadline(0, 4)).toBe("Thanks for playing!");
    expect(finalHeadline(null, 4)).toBe("Thanks for playing!");
  });
});
