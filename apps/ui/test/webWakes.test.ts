import { describe, expect, it } from "@effect/vitest";

import { awayTimer } from "../src/web/device.ts";

describe("how long the page was away", () => {
  const clock = () => {
    let now = 1_000;
    return { now: () => now, pass: (ms: number) => void (now += ms) };
  };

  it("measures from when the page left the screen", () => {
    const time = clock();
    const away = awayTimer(time.now);
    away.hidden();
    time.pass(4_000);
    // Hidden again before it's shown, as pagehide after visibilitychange, it still left at the first.
    away.hidden();
    time.pass(3_000);
    expect(away.shown()).toBe(7_000);
  });

  it("counts a second notice of the same return as no time away", () => {
    const time = clock();
    const away = awayTimer(time.now);
    away.hidden();
    time.pass(60_000);
    expect(away.shown()).toBe(60_000);
    expect(away.shown()).toBe(0);
  });

  it("counts from the start a page that opened hidden", () => {
    const time = clock();
    const away = awayTimer(time.now, true);
    time.pass(45_000);
    expect(away.shown()).toBe(45_000);
  });
});
