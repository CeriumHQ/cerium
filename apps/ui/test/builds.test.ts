import { MIN_RPC_VERSION, RPC_VERSION } from "@cerium/rpc";
import { describe, expect, it } from "@effect/vitest";

import { webContentPolicy } from "../scripts/webPolicy.ts";
import { buildAddress, buildToMoveTo, fetchAvailableBuilds, retryDelay } from "../src/web/builds.ts";

const current = { version: "2.0.0", rpcVersion: RPC_VERSION };

describe("which build the web client runs", () => {
  it("stays on its build for a desktop of the same version", () => {
    expect(buildToMoveTo({ version: "2.0.0", rpcVersion: RPC_VERSION }, current)).toBeUndefined();
    expect(buildToMoveTo(undefined, current)).toBeUndefined();
  });

  it("stays on its build for an older desktop it reads", () => {
    expect(buildToMoveTo({ version: "1.9.0", rpcVersion: RPC_VERSION - 1 }, current)).toBeUndefined();
    expect(buildToMoveTo({ version: "1.0.0", rpcVersion: MIN_RPC_VERSION }, current)).toBeUndefined();
    expect(buildToMoveTo({ version: "2.0.1", rpcVersion: RPC_VERSION }, current)).toBeUndefined();
  });

  it("moves to a newer desktop's build, or one that doesn't say what it speaks", () => {
    expect(buildToMoveTo({ version: "2.1.0", rpcVersion: RPC_VERSION + 1 }, current)).toBe("2.1.0");
    expect(buildToMoveTo({ version: "0.9.0" }, current)).toBe("0.9.0");
  });
});

describe("where a build opens", () => {
  const none = new URLSearchParams();

  it("takes the open thread there, with its machine", () => {
    expect(buildAddress("1.2.3", { thread: "thr_1", machine: "desk" }, none)).toBe(
      "/v/1.2.3/?machine=desk&thread=thr_1",
    );
    expect(buildAddress("1.2.3", { thread: "thr_1" }, none)).toBe("/v/1.2.3/?thread=thr_1");
  });

  it("takes the thread and machine a tapped notification opened Cerium for", () => {
    const launched = new URLSearchParams({ machine: "laptop", thread: "thr_9" });
    expect(buildAddress("1.2.3", { machine: "desk" }, launched)).toBe(
      "/v/1.2.3/?machine=laptop&thread=thr_9",
    );
    // The open thread goes with its own machine, not the tapped one's.
    expect(buildAddress("1.2.3", { thread: "thr_1", machine: "desk" }, launched)).toBe(
      "/v/1.2.3/?machine=desk&thread=thr_1",
    );
  });

  it("carries no machine without a thread", () => {
    expect(buildAddress("1.2.3", { machine: "desk" }, none)).toBe("/v/1.2.3/");
  });
});

describe("which builds the relay serves", () => {
  const answering = (response: Response | Error) =>
    (async () => {
      if (response instanceof Error) throw response;
      return response;
    }) as unknown as typeof fetch;
  const listing = (body: unknown, status = 200) => answering(new Response(JSON.stringify(body), { status }));

  it("reads the versions the relay lists", async () => {
    const versions = await fetchAvailableBuilds(listing({ versions: ["1.0.0", 2, "1.1.0"] }));
    expect([...(versions ?? [])]).toEqual(["1.0.0", "1.1.0"]);
  });

  it("takes a missing or unreadable list as none, so it stays on this build", async () => {
    expect((await fetchAvailableBuilds(listing({}, 404)))?.size).toBe(0);
    expect((await fetchAvailableBuilds(answering(new Response("<!doctype html>"))))?.size).toBe(0);
  });

  it("can't say when the request fails or the relay does, so it asks again", async () => {
    expect(await fetchAvailableBuilds(answering(new TypeError("Failed to fetch")))).toBeUndefined();
    expect(await fetchAvailableBuilds(listing({}, 503))).toBeUndefined();
    expect(await fetchAvailableBuilds(listing({}, 429))).toBeUndefined();
  });

  it("asks again sooner at first, then once a minute", () => {
    expect(retryDelay(0)).toBe(2_000);
    expect(retryDelay(1)).toBe(4_000);
    expect(retryDelay(10)).toBe(60_000);
  });
});

describe("the web client's content policy", () => {
  const imageSources = webContentPolicy()
    .split("; ")
    .find((directive) => directive.startsWith("img-src "))
    ?.split(" ")
    .slice(1);

  it("shows the account's picture from Clerk's image host", () => {
    expect(imageSources).toContain("https://img.clerk.com");
  });

  it("loads images from no other site than GitHub's and Clerk's", () => {
    expect(imageSources).not.toContain("https:");
    expect(imageSources).not.toContain("*");
    expect(imageSources).not.toContain("https://*.clerk.com");
  });
});
