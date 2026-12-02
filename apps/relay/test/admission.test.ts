import { hashSecret, LINK_LIFETIME_MS, type AccountId, type DeviceId, type LinkId } from "@cerium/protocol";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import { Admission, admittedAccount, admittedLink, forgetKnownAccount } from "../src/admission.ts";
import type { Env } from "../src/env.ts";
import { Link } from "../src/link.ts";
import { linkPage } from "../src/linkPage.ts";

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

const accountId = "user_existing" as AccountId;
const credential = { accountId, deviceId: "d".repeat(22) as DeviceId, secret: "s".repeat(43) };

const fixture = () => {
  const store = new Map<string, unknown>();
  const kv = {
    get: (key: string) => store.get(key),
    put: (key: string, value: unknown) => store.set(key, value),
    delete: (key: string) => store.delete(key),
  };
  const state = { storage: { kv } } as unknown as DurableObjectState;
  const account = { hasAccount: vi.fn<() => Promise<boolean>>(async () => true) };
  const bucket = {};
  const issued = "a".repeat(64) as LinkId;
  const accounts = vi.fn<(name: string) => typeof account>(() => account);
  const links = vi.fn<(name: string) => typeof bucket>(() => bucket);
  const check = vi.fn<(id: string) => void>((id) => {
    if (id !== issued) throw new Error("Unknown namespace");
  });
  let directory: Admission;
  const env = {
    ADMISSION: { getByName: () => directory },
    ACCOUNTS: { getByName: accounts },
    LINKS: { getByName: links, idFromString: check },
  } as unknown as Env;
  const wake = () => {
    directory = new Admission(state, env);
  };
  wake();
  return { env, links, check, bucket, issued, account, accounts, directory: () => directory, wake };
};

describe("relay object admission", () => {
  it("remembers a populated legacy account across directory restarts and credential types", async () => {
    const f = fixture();
    expect(await admittedAccount(f.env, credential)).toBe(f.account);
    f.wake();
    expect(await f.directory().account(accountId)).toBe("known");
    expect(await admittedAccount(f.env, { accountId, grantId: "g".repeat(16), secret: "r".repeat(43) })).toBe(
      f.account,
    );
    expect(f.account.hasAccount).toHaveBeenCalledTimes(1);
    f.account.hasAccount.mockResolvedValue(false);
    f.directory().forget(accountId);
    forgetKnownAccount(f.env, accountId);
    expect(await admittedAccount(f.env, credential)).toBe("missing");
  });

  it("bounds read-only discovery globally and keeps admitted accounts available when it is busy", async () => {
    vi.spyOn(Date, "now").mockReturnValue(120_000);
    const f = fixture();
    f.account.hasAccount.mockResolvedValue(false);
    for (let i = 0; i < 12; i++) expect(await admittedAccount(f.env, credential)).toBe("missing");
    f.wake();
    expect(await admittedAccount(f.env, credential)).toBe("busy");
    expect(f.account.hasAccount).toHaveBeenCalledTimes(12);
    f.directory().remember(accountId);
    expect(await admittedAccount(f.env, credential)).toBe(f.account);
  });

  it("only dispatches namespace-issued IDs to a fixed bucket, and bounds old links for one lifetime", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(120_000);
    const f = fixture();
    expect(await admittedLink(f.env, "f".repeat(64) as LinkId)).toBe("missing");
    expect(f.links).not.toHaveBeenCalled();
    expect(await admittedLink(f.env, f.issued)).toBe(f.bucket);
    expect(f.links).toHaveBeenLastCalledWith("bucket/a");
    const old = "L".repeat(43) as LinkId;
    expect(await admittedLink(f.env, old)).toBe(f.bucket);
    expect(f.links).toHaveBeenLastCalledWith(old);
    f.wake();
    now.mockReturnValue(120_000 + LINK_LIFETIME_MS);
    f.links.mockClear();
    expect(await admittedLink(f.env, old)).toBe("missing");
    expect(f.links).not.toHaveBeenCalled();
  });
});

it("serves the device page with anti-framing headers and its configured Clerk script origin", async () => {
  const response = linkPage(
    new Request("https://relay.test/link"),
    {
      CLERK_PUBLISHABLE_KEY: `pk_test_${btoa("clerk.example.test$")}`,
    } as Env,
    "the sign-in page",
  );
  expect(await response.text()).toBe("the sign-in page");
  expect(response.headers.get("X-Frame-Options")).toBe("DENY");
  expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  const policy = response.headers.get("Content-Security-Policy");
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).toContain("script-src 'self' https://clerk.example.test ");
  expect(policy).toContain("object-src 'none'");
});

it("expires and burns individual sign-ins without disturbing other links in their bucket", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  const rows = new Map<string, unknown>();
  let alarm: number | null = null;
  const storage = {
    getAlarm: async () => alarm,
    setAlarm: async (at: number) => {
      alarm = at;
    },
    deleteAll: async () => {
      rows.clear();
      alarm = null;
    },
    kv: {
      get: (key: string) => rows.get(key),
      put: (key: string, value: unknown) => rows.set(key, value),
      delete: (key: string) => rows.delete(key),
      list: ({ prefix, end, limit }: { prefix: string; end?: string; limit: number }) =>
        [...rows]
          .filter(([k]) => k.startsWith(prefix) && (end === undefined || k < end))
          .sort(([a], [b]) => a.localeCompare(b))
          .slice(0, limit),
    },
  };
  const links = new Link({ storage } as unknown as DurableObjectState, {} as Env);
  const request = {
    device: { kind: "browser", name: "Test", platform: "ios", channel: "stable", version: "1" },
    secretHash: await hashSecret("test-secret"),
  } as const;
  const first = "a".repeat(64) as LinkId;
  const second = ("a" + "b".repeat(63)) as LinkId;
  const start = Date.now();
  await links.create(request, first);
  now.mockReturnValue(start + 5_000);
  await links.create(request, second);
  expect(alarm).toBe(start + LINK_LIFETIME_MS);
  expect(await links.claim("test-secret", "unconfirmed", first)).toBe("expired");
  expect(links.view(second)?.status).toBe("pending");
  now.mockReturnValue(start + LINK_LIFETIME_MS);
  await links.alarm();
  expect(links.view(second)?.status).toBe("pending");
  expect(alarm).toBe(start + LINK_LIFETIME_MS + 5_000);
  now.mockReturnValue(start + LINK_LIFETIME_MS + 5_000);
  await links.alarm();
  expect(rows.size).toBe(0);
});
