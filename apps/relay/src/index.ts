import {
  HistoryRequest,
  CloudThreadStateView,
  ClaimLinkRequest,
  ConfirmLinkRequest,
  CreateLinkRequest,
  credentialFromProtocols,
  DeviceId,
  LinkId,
  parseCredential,
  RenameDeviceRequest,
  ThreadId,
  type CreateLinkResponse,
} from "@cerium/protocol";

import { admittedAccount, admittedLink, forgetKnownAccount, linkBucket } from "./admission.ts";
import type { Outcome } from "./account.ts";
import { assistantApproval, assistantRoute } from "./assistants.ts";
import { clerkUser } from "./clerk.ts";
import { vapidKeys, type Env } from "./env.ts";
import { bearer, json, param, readBody, refuse, refusedSocket } from "./http.ts";
import linkHtml from "./link.html";
import { linkPage } from "./linkPage.ts";
import { limit, tooMany } from "./limits.ts";

export { Admission } from "./admission.ts";
export { Account } from "./account.ts";
export { Link } from "./link.ts";

// The Worker admits requests before routing them to account objects or the shared sign-in buckets.

const answer = (outcome: Outcome): Response =>
  outcome.ok ? new Response(null, { status: 204 }) : refuse(outcome.status, outcome.message);

const route = async (request: Request, env: Env): Promise<Response> => {
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter((part) => part !== "");
  const [api, resource, id, action] = parts;
  if (api !== "api" || parts.length > 4) return refuse(404, "Not found.");
  const refused = await limit(env, request, resource, id);
  if (refused !== undefined) return refused;
  const method = request.method;

  if (resource === "config" && method === "GET" && id === undefined) {
    const vapid = vapidKeys(env);
    return json({
      publishableKey: env.CLERK_PUBLISHABLE_KEY,
      ...(vapid === undefined ? {} : { vapidPublicKey: vapid.publicKey }),
    });
  }

  // A machine starts signing in.
  if (resource === "links" && id === undefined && method === "POST") {
    const body = await readBody(request, CreateLinkRequest);
    if (body === undefined) return refuse(400, "That sign-in request isn't one the relay understands.");
    const linkId = env.LINKS.newUniqueId().toString() as LinkId;
    const created = await linkBucket(env, linkId).create(body, linkId);
    if (!created.ok) return refuse(created.status, created.message);
    return json(
      {
        id: linkId,
        url: `${env.PUBLIC_ORIGIN}/link#${linkId}`,
        expiresAt: created.expiresAt,
      } satisfies CreateLinkResponse,
      201,
    );
  }

  if (resource === "links" && id !== undefined) {
    const linkId = param(id, LinkId);
    if (linkId === undefined) return refuse(404, "This sign-in link doesn't exist.");
    const getter = action === undefined && method === "GET";
    const confirming = action === "confirm" && method === "POST";
    const claiming = action === "claim" && method === "POST";
    if (!getter && !confirming && !claiming) return refuse(405, "Not allowed.");
    const secret = bearer(request);
    if (claiming && secret === undefined) return refuse(401, "The machine's secret is missing.");
    const accountId = confirming ? await clerkUser(request, env) : undefined;
    if (confirming && accountId === undefined) return refuse(401, "Sign in to connect this machine.");
    const link = await admittedLink(env, linkId);
    if (link === "busy") return tooMany(60);
    if (link === "missing")
      return refuse(
        claiming || confirming ? 410 : 404,
        "This sign-in link has expired. Start again from Cerium.",
      );

    if (getter) {
      const view = await link.view(linkId);
      return view === undefined
        ? refuse(404, "This sign-in link has expired. Start again from Cerium.")
        : json(view);
    }
    if (accountId !== undefined) {
      const body = await readBody(request, ConfirmLinkRequest);
      if (body === undefined) return refuse(400, "That confirmation isn't one the relay understands.");
      const outcome = await link.confirm(linkId, accountId, body.profile);
      return outcome.ok ? json(outcome.response) : refuse(outcome.status, outcome.message);
    }
    if (claiming && secret !== undefined) {
      // Without a code it only asks whether the machine joined already.
      const body = await readBody(request, ClaimLinkRequest);
      if (body === undefined) return refuse(400, "That claim isn't one the relay understands.");
      const outcome = await link.claim(secret, body.code, linkId);
      if (outcome === "expired") return refuse(410, "The sign-in link expired before it was confirmed.");
      if (outcome === "forbidden") return refuse(403, "That isn't the machine that started this sign-in.");
      return json(outcome);
    }
    return refuse(405, "Not allowed.");
  }

  // A signed-in device's live connection.
  if (resource === "connect" && id === undefined) {
    if (request.headers.get("Upgrade") !== "websocket") return refuse(426, "Connect with a WebSocket.");
    const credential = credentialFromProtocols(request.headers.get("Sec-WebSocket-Protocol"));
    if (credential === undefined) return refusedSocket("invalid");
    const account = await admittedAccount(env, credential);
    if (account === "busy") return tooMany(60);
    return account === "missing" ? refusedSocket("invalid") : account.fetch(request);
  }

  // A thread of another machine, read from the cloud copy.
  if (resource === "sync" && id !== undefined && action !== undefined && method === "GET") {
    const credential = parseCredential(bearer(request) ?? "");
    if (credential === undefined) return refuse(401, "This device isn't signed in.");
    const machine = param(id, DeviceId);
    const threadId = param(action, ThreadId);
    if (machine === undefined || threadId === undefined)
      return refuse(404, "That thread isn't in your account.");
    const query = new URL(request.url).searchParams;
    const before = query.get("before");
    const state = param(query.get("state"), CloudThreadStateView);
    const page = query.has("page")
      ? param({ ...(before === null ? {} : { after: Number(before) }) }, HistoryRequest)
      : undefined;
    if (query.has("page") && page === undefined) return refuse(400, "Invalid history cursor.");
    const account = await admittedAccount(env, credential);
    if (account === "busy") return tooMany(60);
    if (account === "missing") return refuse(401, "This device isn't signed in.");
    const events = await account.threadEvents(
      credential,
      machine,
      threadId,
      state !== undefined && before === null
        ? { state }
        : page === undefined
          ? undefined
          : { ...(page.after === undefined ? {} : { before: page.after }) },
    );
    return typeof events === "string" || events instanceof ReadableStream
      ? new Response(events, {
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        })
      : refuse(events.ok ? 500 : events.status, events.ok ? "Couldn't read that thread." : events.message);
  }

  // The approval page an assistant sends the user to.
  if (resource === "oauth" && action === undefined) return assistantApproval(request, env, id);

  // The account's connected assistants, which any of its devices lists and disconnects.
  if (resource === "assistants") {
    const credential = parseCredential(bearer(request) ?? "");
    if (credential === undefined) return refuse(401, "This device isn't signed in.");
    const account = await admittedAccount(env, credential);
    if (account === "busy") return tooMany(60);
    if (account === "missing") return refuse(401, "This device isn't signed in.");
    if (id === undefined && action === undefined && method === "GET") {
      const listed = await account.listAssistants(credential);
      return "assistants" in listed ? json(listed) : answer(listed);
    }
    if (id !== undefined && action === undefined && method === "DELETE")
      return answer(await account.disconnectAssistant(credential, id));
    return refuse(405, "Not allowed.");
  }

  // Exporting or deleting every synced record in the account.
  if (resource === "account") {
    const credential = parseCredential(bearer(request) ?? "");
    if (credential === undefined) return refuse(401, "This device isn't signed in.");
    const account = await admittedAccount(env, credential);
    if (account === "busy") return tooMany(60);
    if (account === "missing") return refuse(401, "This device isn't signed in.");
    if (id === "export" && action === undefined && method === "GET") {
      const exported = await account.exportData(credential);
      return typeof exported === "string"
        ? new Response(exported, {
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "no-store",
              "Content-Disposition": 'attachment; filename="cerium-account-export.json"',
            },
          })
        : answer(exported);
    }
    if (id === undefined && action === undefined && method === "DELETE") {
      const outcome = await account.deleteAccount(credential);
      if (outcome.ok) forgetKnownAccount(env, credential.accountId);
      return answer(outcome);
    }
    return refuse(405, "Not allowed.");
  }

  // Renaming and removing devices.
  if (resource === "devices" && id !== undefined) {
    const credential = parseCredential(bearer(request) ?? "");
    if (credential === undefined) return refuse(401, "This device isn't signed in.");
    const targetId = param(id, DeviceId);
    if (targetId === undefined) return refuse(404, "That device isn't part of your account.");
    const account = await admittedAccount(env, credential);
    if (account === "busy") return tooMany(60);
    if (account === "missing") return refuse(401, "This device isn't signed in.");
    if (action === undefined && method === "PATCH") {
      const body = await readBody(request, RenameDeviceRequest);
      if (body === undefined) return refuse(400, "A device's name is 1 to 64 characters.");
      return answer(await account.rename(credential, targetId, body.name));
    }
    if (action === undefined && method === "DELETE")
      return answer(await account.remove(credential, targetId));
    return refuse(405, "Not allowed.");
  }

  return refuse(404, "Not found.");
};

export default {
  async fetch(request, env) {
    try {
      const { pathname } = new URL(request.url);
      if (["/link", "/link/", "/link.html"].includes(pathname)) return linkPage(request, env, linkHtml);
      return (await assistantRoute(request, env)) ?? (await route(request, env));
    } catch (error) {
      console.error(error);
      return refuse(500, "Cerium's relay hit a problem. Try again in a moment.");
    }
  },
} satisfies ExportedHandler<Env>;
