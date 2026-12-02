import { LINK_LIFETIME_MS, type AccountId, type Credential, type LinkId } from "@cerium/protocol";
import { DurableObject } from "cloudflare:workers";

import type { Env } from "./env.ts";
import type { GrantToken } from "./oauth.ts";

const MINUTE = 60_000;

// One persistent budget across addresses, routes, isolates, and Cloudflare locations. Only legacy
// discovery spends it. An admitted account still checks every device secret and OAuth token itself.
export class Admission extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    if (ctx.storage.kv.get("legacy-links-until") === undefined)
      ctx.storage.kv.put("legacy-links-until", Date.now() + LINK_LIFETIME_MS);
  }

  private spend(key: string, allowance: number): boolean {
    const kv = this.ctx.storage.kv;
    const minute = Math.floor(Date.now() / MINUTE);
    const last = kv.get<{ minute: number; count: number }>(key);
    const count = last?.minute === minute ? last.count : 0;
    if (count >= allowance) return false;
    kv.put(key, { minute, count: count + 1 });
    return true;
  }

  remember(accountId: AccountId): void {
    this.ctx.storage.kv.put(`account/${accountId}`, true);
  }

  forget(accountId: AccountId): void {
    this.ctx.storage.kv.delete(`account/${accountId}`);
  }

  async account(accountId: AccountId): Promise<"known" | "missing" | "busy"> {
    if (this.ctx.storage.kv.get(`account/${accountId}`) === true) return "known";
    if (!this.spend("account-lookups", 12)) return "busy";
    // Older installations have no directory entry. A miss performs a read-only existence check.
    const exists = await this.env.ACCOUNTS.getByName(accountId).hasAccount();
    if (!exists) return "missing";
    this.remember(accountId);
    return "known";
  }

  legacyLink(): "allow" | "expired" | "busy" {
    // Random links issued by the previous deployment expire ten minutes after the switch.
    const until = this.ctx.storage.kv.get<number>("legacy-links-until")!;
    if (Date.now() >= until) return "expired";
    return this.spend("legacy-link-lookups", 60) ? "allow" : "busy";
  }
}

export const directory = (env: Env) => env.ADMISSION.getByName("directory");

// Cache positive directory entries to keep ordinary device traffic local to the Worker; an account
// still authenticates every request, and full account deletion evicts it here as well.
const knownAccounts = new WeakMap<Env, Set<AccountId>>();

export const forgetKnownAccount = (env: Env, accountId: AccountId): void => {
  knownAccounts.get(env)?.delete(accountId);
};

export const admittedAccount = async (env: Env, token: Credential | GrantToken) => {
  const { accountId, secret } = token;
  if (
    !/^user_[a-zA-Z0-9_-]{1,128}$/.test(accountId) ||
    ("deviceId" in token ? token.deviceId.length !== 22 : token.grantId.length !== 16 || secret.length !== 43)
  )
    return "missing";
  let known = knownAccounts.get(env);
  if (!known?.has(accountId)) {
    const status = await directory(env).account(accountId);
    if (status !== "known") return status;
    if (known === undefined) {
      known = new Set();
      knownAccounts.set(env, known);
    }
    if (known.size >= 1024) known.delete(known.values().next().value!);
    known.add(accountId);
  }
  return env.ACCOUNTS.getByName(accountId);
};

// The namespace authenticates its own 64-hex IDs. All issued links share sixteen objects so
// anonymous creation and polling can never allocate one object per request.
export const linkBucket = (env: Env, id: LinkId) => env.LINKS.getByName(`bucket/${id[0]}`);

export const admittedLink = async (env: Env, id: LinkId) => {
  if (/^[a-f0-9]{64}$/.test(id)) {
    try {
      env.LINKS.idFromString(id);
    } catch {
      return "missing";
    }
    return linkBucket(env, id);
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(id)) return "missing";
  const status = await directory(env).legacyLink();
  return status === "allow" ? env.LINKS.getByName(id) : status === "busy" ? "busy" : "missing";
};
