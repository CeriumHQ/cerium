import {
  LINK_LIFETIME_MS,
  type AccountId,
  type ClaimLinkResponse,
  type ConfirmLinkRequest,
  type ConfirmLinkResponse,
  type CreateLinkRequest,
  type LinkId,
  type LinkView,
} from "@cerium/protocol";
import { DurableObject } from "cloudflare:workers";

import type { Env } from "./env.ts";
import { approve, claim, confirmation, startLink, viewOf, type Pending, type Refusal } from "./linking.ts";

// A pending sign-in stays claimable until it expires, so a device can retry a lost reply.
// Each bucket owns multiple links. Older links have their own object during rollout.

export type CreateOutcome = { readonly ok: true; readonly expiresAt: number } | Refusal;

export type ConfirmOutcome = { readonly ok: true; readonly response: ConfirmLinkResponse } | Refusal;

export type ClaimOutcome = ClaimLinkResponse | "expired" | "forbidden";

// The previous deployment stored one pending link under this literal key.
const keyOf = (id?: LinkId) => (id?.length === 64 ? id : "link");

export class Link extends DurableObject<Env> {
  /** One confirmation or claim at a time: two clicks, or two claims, mustn't race. */
  private queue: Promise<unknown> = Promise.resolve();

  async create(request: CreateLinkRequest, id?: LinkId): Promise<CreateOutcome> {
    return this.serially(async () => {
      const link = startLink(request, Date.now() + LINK_LIFETIME_MS);
      if ("ok" in link) return link;
      const storage = this.ctx.storage;
      const alarm = await storage.getAlarm();
      storage.kv.put(keyOf(id), link);
      if (id !== undefined) storage.kv.put(`expires/${link.expiresAt}/${id}`, id);
      if (alarm === null || alarm > link.expiresAt) await storage.setAlarm(link.expiresAt);
      return { ok: true, expiresAt: link.expiresAt };
    });
  }

  view(id?: LinkId): LinkView | undefined {
    const link = this.read(id);
    return link === undefined ? undefined : viewOf(link);
  }

  /** The user, signed in with Clerk, lets the machine into their account. */
  async confirm(
    id: LinkId,
    accountId: AccountId,
    profile: ConfirmLinkRequest["profile"],
  ): Promise<ConfirmOutcome> {
    return this.serially(async () => {
      const link = this.read(id);
      if (link === undefined)
        return { ok: false, status: 410, message: "This sign-in link has expired. Start again from Cerium." };
      const approved = await approve(link, accountId, profile);
      if (!approved.ok) return approved;
      this.ctx.storage.kv.put(keyOf(id), approved.link);
      return { ok: true, response: confirmation(id, approved.link, approved.code) };
    });
  }

  /** The machine that started the sign-in, with its secret and, once the page handed it over, the code. */
  async claim(secret: string, code: string | undefined, id?: LinkId): Promise<ClaimOutcome> {
    return this.serially(async () => {
      const link = this.read(id);
      if (link === undefined) return "expired";
      const outcome = await claim(link, secret, code);
      switch (outcome._tag) {
        case "forbidden":
          return "forbidden";
        case "burn":
          this.ctx.storage.kv.delete(keyOf(id));
          return "expired";
        case "wait":
          return { _tag: "Pending" };
        case "linked":
          return { _tag: "Linked", account: outcome.account, deviceId: outcome.deviceId };
        case "join": {
          const { id: accountId, ...profile } = outcome.account;
          const account = this.env.ACCOUNTS.get(this.env.ACCOUNTS.idFromName(accountId));
          const deviceId = await account.link(
            accountId,
            link.device,
            link.secretHash,
            link.installation,
            profile,
          );
          this.ctx.storage.kv.put<Pending>(keyOf(id), {
            ...link,
            linked: { account: outcome.account, deviceId },
          });
          return { _tag: "Linked", account: outcome.account, deviceId };
        }
      }
    });
  }

  override async alarm(): Promise<void> {
    return this.serially(async () => {
      const storage = this.ctx.storage;
      // The old single-link alarm only has the literal "link" key. A bucket indexes each
      // expiry in chronological order, so idle links can be removed in bounded batches.
      if (storage.kv.get("link") !== undefined) {
        await storage.deleteAll();
        return;
      }
      const due = Array.from(
        storage.kv.list<LinkId>({
          prefix: "expires/",
          end: `expires/${Date.now() + 1}`,
          limit: 256,
        }),
      );
      for (const [key, id] of due) {
        storage.kv.delete(id);
        storage.kv.delete(key);
      }
      const [next] = storage.kv.list({ prefix: "expires/", limit: 1 });
      if (next === undefined) await storage.deleteAll();
      else await storage.setAlarm(Number(next[0].split("/")[1]));
    });
  }

  private serially<A>(run: () => Promise<A>): Promise<A> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private read(id?: LinkId): Pending | undefined {
    const link = this.ctx.storage.kv.get<Pending>(keyOf(id));
    return link === undefined || link.expiresAt <= Date.now() ? undefined : link;
  }
}
