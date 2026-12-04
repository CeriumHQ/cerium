import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import { assistantApproval } from "../src/assistants.ts";
import type { Env } from "../src/env.ts";
import { registerClient } from "../src/oauth.ts";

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

const origin = "https://cerium.example";

const clientId = () => {
  const answer = registerClient({ client_name: "Grok", redirect_uris: ["https://grok.example/callback"] });
  if (!("client_id" in answer)) throw new Error(answer.error_description);
  return answer.client_id;
};

const query = (extra: Record<string, string> = {}) =>
  new URLSearchParams({
    response_type: "code",
    client_id: clientId(),
    redirect_uri: "https://grok.example/callback",
    code_challenge: "a".repeat(43),
    code_challenge_method: "S256",
    state: "xyz",
    ...extra,
  });

const askClient = async (params: URLSearchParams) =>
  assistantApproval(
    new Request(`${origin}/api/oauth/client?${params.toString()}`),
    { PUBLIC_ORIGIN: origin } as Env,
    "client",
  );

describe("the approval API", () => {
  it("refuses a malformed authorization request locally rather than answering with a redirect", async () => {
    const response = await askClient(query({ code_challenge_method: "plain" }));
    expect(response.status).toBe(400);
    expect(await response.json()).not.toHaveProperty("next");
  });

  it("keeps an explicit denial redirect on a valid authorization request", async () => {
    const response = await askClient(query());
    expect(response.status).toBe(200);
    const body = (await response.json()) as { deny?: string };
    const deny = new URL(body.deny ?? "");
    expect(deny.origin + deny.pathname).toBe("https://grok.example/callback");
    expect(deny.searchParams.get("error")).toBe("access_denied");
    expect(deny.searchParams.get("iss")).toBe(origin);
  });
});
