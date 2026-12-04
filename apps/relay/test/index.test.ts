import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import worker from "../src/index.ts";
import type { Env } from "../src/env.ts";

vi.mock("../src/link.html", () => ({ default: "the sign-in page" }));

vi.mock("../src/account.ts", () => ({
  Account: class Account {
    readonly mocked = true;
  },
}));

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    readonly env: Env;
    constructor(ctx: DurableObjectState, env: Env) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const id = "a".repeat(64);

const fixture = () => {
  const claim = vi.fn<() => Promise<{ readonly _tag: "Pending" }>>(async () => ({ _tag: "Pending" }));
  const unlimited = { limit: async () => ({ success: true }) };
  const env = {
    SIGN_IN_LIMIT: unlimited,
    PUBLIC_LIMIT: unlimited,
    ADDRESS_LIMIT: unlimited,
    DEVICE_LIMIT: unlimited,
    CONNECT_LIMIT: unlimited,
    ASSISTANT_LIMIT: unlimited,
    LINKS: {
      getByName: () => ({ claim }),
      idFromString: () => ({}),
    },
  } as unknown as Env;
  return { claim, env };
};

const request = (body: string) =>
  new Request(`https://relay.test/api/links/${id}/claim`, {
    method: "POST",
    headers: { Authorization: "Bearer secret", "Content-Type": "application/json" },
    body,
  });

const fetch = (input: Request, env: Env) =>
  (worker.fetch as (request: Request, env: Env) => Promise<Response>)(input, env);

describe("claiming a sign-in link", () => {
  it("refuses a malformed claim body instead of treating it as a poll", async () => {
    for (const body of ["not-json", "[]", "null", JSON.stringify({ code: "bad" })]) {
      const { claim, env } = fixture();
      const response = await fetch(request(body), env);
      expect(response.status).toBe(400);
      expect(claim).not.toHaveBeenCalled();
    }
  });

  it("treats a valid empty object as a poll", async () => {
    const { claim, env } = fixture();
    const response = await fetch(request("{}"), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ _tag: "Pending" });
    expect(claim).toHaveBeenCalledWith("secret", undefined, id);
  });
});
