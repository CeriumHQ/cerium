import { describe, expect, it } from "vite-plus/test";

import { hostName, isLoopbackHost, isLoopbackName } from "../src/loopback.ts";

describe("loopback names", () => {
  it("takes this computer's loopback names on any port", () => {
    for (const host of [
      "127.0.0.1:4317",
      "127.0.0.1",
      "LOCALHOST:8080",
      "localhost.:9000",
      "app.localhost:1",
      "127.1.2.3:5",
      "[::1]:4317",
      "[::ffff:127.0.0.1]:4317",
    ])
      expect(isLoopbackHost(host)).toBe(true);
  });
  it("refuses other names, rebinding domains and malformed headers", () => {
    for (const host of [
      undefined,
      "",
      "evil.example:4317",
      "localhost.evil.example",
      "127.0.0.1.nip.io",
      "192.168.1.2:4317",
      "[::2]",
      "localhost/path",
      "user@localhost",
      "localhost:4317 ",
      "localhost?x",
    ])
      expect(isLoopbackHost(host)).toBe(false);
  });
  it("normalizes names for comparison", () => {
    expect(hostName("MyBox.Local.:4317")).toBe("mybox.local");
    expect(hostName("[::1]:1")).toBe("[::1]");
    expect(isLoopbackName("[::1]")).toBe(true);
  });
});
