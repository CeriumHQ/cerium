import { describe, expect, it } from "@effect/vitest";

import { hexOf } from "../src/web/statusBar.ts";

describe("hexOf", () => {
  it("reads rgb and rgba", () => {
    expect(hexOf("rgb(18, 52, 86)")).toBe("#123456");
    expect(hexOf("rgba(255, 0, 16, 0.5)")).toBe("#ff0010");
    expect(hexOf("rgb(18 52 86)")).toBe("#123456");
  });
  it("reads color(srgb) from color-mix", () => {
    expect(hexOf("color(srgb 0.0705882 0.203922 0.337255)")).toBe("#123456");
    expect(hexOf("color(srgb 1.2 -0.1 0.5)")).toBe("#ff0080");
  });
  it("leaves other forms unread", () => {
    expect(hexOf("oklch(0.5 0.1 200)")).toBeUndefined();
  });
});
