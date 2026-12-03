import {
  boundedOverview,
  byteBatches,
  buildFromQuery,
  utf8Bytes,
  credentialFromProtocols,
  DeviceMessage,
  hashSecret,
  MAX_DRAFT_BYTES,
  MAX_TASK_BYTES,
  randomToken,
  RELAY_PROTOCOL,
  type AccountId,
  type AccountProfile,
  type AssistantMessage,
  type AssistantRequest,
  type AssistantResult,
  type ConfirmLinkRequest,
  type ConnectedAssistants,
  type ConnectionId,
  type CloudThreadStateView,
  type Credential,
  type DeviceDraft,
  type DeviceId,
  type DraftEntry,
  type Installation,
  type NotificationKind,
  type PendingThreadAction,
  type PushMessage,
  type PushPayload,
  type RelayMessage,
  type SyncMessage,
  type TaskEntry,
  type ThreadId,
  type ThreadOverview,
} from "@cerium/protocol";
import { DurableObject } from "cloudflare:workers";
import { and, asc, desc, eq, gt, isNotNull, isNull, lt, lte, sql, type SQL } from "drizzle-orm";
import { drizzle, type DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import { Option, Schema } from "effect";

import { exportAccountSnapshot, wipeAccountData } from "./accountData.ts";
import { directory } from "./admission.ts";
import migrations from "../migrations/migrations.js";
import { exchangeAssistantToken } from "./assistantTokens.ts";
import { leftBehind, stateSender, type DeviceRow } from "./devices.ts";
import { vapidKeys, type Env } from "./env.ts";
import { refusedSocket, signOut } from "./http.ts";
import {
  handleMcp,
  THREAD_MESSAGES,
  threadMessages,
  threadSummary,
  type AssistantDesk,
  type Computer,
  type ThreadSummary,
} from "./mcp.ts";
import {
  isShowing,
  kindsOf,
  notificationBody,
  recipients,
  threadKey,
  type Presence,
  type PushRow,
} from "./notify.ts";
import { CODE_TTL_MS, siteOf, type GrantToken, type OAuthError, type Tokens } from "./oauth.ts";
import * as tables from "./schema.ts";
import {
  accountDraftsJson,
  accountTasksJson,
  accountThreadsJson,
  appendBatch,
  cloudHistorySlice,
  eventUploadRows,
  historyStream,
  withArchivedState,
} from "./sync.ts";
import { forgetMachineRead, forgetRead, saveOverview } from "./threadRows.ts";
import { CloudThreadState } from "./threadState.ts";
import { send, sendJson } from "./socket.ts";
import { connectionTag, forwardFrame, routeFrame, type Live } from "./tunnel.ts";
import { pushTopic, sendPush } from "./webPush.ts";

// One Cerium account: its devices, and every device's WebSocket. The sockets hibernate between
// messages and `ping` is answered without waking the object, so an idle connection costs nothing.
// Frames one device tunnels to another pass through here unread, every desktop's threads are kept
// here, so every device sees them all, and browsers that asked for them are sent push notifications
// about those threads.

/** What a refused action reports to the Worker, which answers with it. */
export type Outcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: number; readonly message: string };

const done: Outcome = { ok: true };
const refused = (status: number, message: string): Outcome => ({ ok: false, status, message });

/**
 * What each device socket carries through hibernation: who it is, what its window shows, and for a
 * desktop, whether it takes assistants' calls.
 */
type Attachment = Live & Presence & { readonly assistants?: boolean };

/** The most of a thread's stored events one `read_thread` parses, in bytes. */
const MAX_READ_BYTES = 4_000_000;

/** How long an assistant's call waits for the desktop's answer. */
const ASSISTANT_CALL_MS = 25_000;

/** A desktop's answer an assistant's call waits on, with the connection it was asked on. */
interface PendingCall {
  readonly connection: string;
  readonly settle: (result: AssistantResult) => void;
}

/** How long a push service keeps a notification for a phone that's off or out of reach. */
const PUSH_TTL_S = 24 * 60 * 60;

/** How long a sent or discarded draft is remembered as gone, against devices that were offline. */
const GONE_DRAFTS_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

const decodeDeviceMessage = Schema.decodeUnknownOption(Schema.fromJsonString(DeviceMessage));

export class Account extends DurableObject<Env> {
  private readonly db: DrizzleSqliteDODatabase;
  /** The devices table while the object is awake; every write drops it. */
  private cached: Array<DeviceRow> | undefined;
  /** Assistants' calls waiting on a desktop, by call id; they live only as long as their request. */
  private readonly pending = new Map<string, PendingCall>();

  private initialized = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.db = drizzle(ctx.storage);
    if (this.db.get(sql`SELECT 1 FROM sqlite_master WHERE name = 'devices' AND type = 'table'`))
      this.initialize();
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  /** Only a verified sign-in may initialize an empty account. */
  private initialize(): void {
    if (this.initialized) return;
    const toldApart = this.upgradeLegacy();
    migrate(this.db, migrations);
    // Tables made before installs were told apart: each sign-in added the device again, so the
    // copies earlier sign-ins left behind go, once.
    if (toldApart) {
      const online = new Set(this.live().map(({ attachment }) => attachment.deviceId));
      for (const row of leftBehind(this.rows(), online)) this.drop(row);
    }
    this.initialized = true;
  }

  /** Read-only discovery for accounts created before admission was recorded. */
  hasAccount(): boolean {
    return (
      this.initialized &&
      this.db.get(sql`SELECT 1 FROM devices UNION ALL SELECT 1 FROM assistants LIMIT 1`) !== undefined
    );
  }

  /**
   * Brings an account made before its tables had Drizzle's migrations, which changed them in place,
   * up to the first migration. Says whether its devices only now record their install.
   */
  private upgradeLegacy(): boolean {
    const exists = (table: string) =>
      this.db.get(sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ${table}`) !== undefined;
    if (exists("__drizzle_migrations") || !exists("devices")) return false;
    const columns = new Set(
      this.db
        .all<{ name: string }>(sql`SELECT name FROM pragma_table_info('devices')`)
        .map(({ name }) => name),
    );
    // Tables made before devices reported the RPC version they speak.
    if (!columns.has("rpc_version")) this.db.run(sql`ALTER TABLE devices ADD COLUMN rpc_version INTEGER`);
    // Devices used to wait for one already in the account to let them in; signing in is enough now.
    this.db
      .update(tables.devices)
      .set({ approvedAt: sql`${tables.devices.createdAt}` })
      .where(isNull(tables.devices.approvedAt))
      .run();
    if (columns.has("installation")) return false;
    this.db.run(sql`ALTER TABLE devices ADD COLUMN installation TEXT`);
    return true;
  }

  /**
   * Adds a device that just signed in, able to see and drive the account at once. An install signing
   * in again takes back its own place: its name, its threads and its id stay, with the new secret.
   */
  async link(
    accountId: AccountId,
    device: DeviceDraft,
    secretHash: string,
    installation: Installation | undefined,
    profile: ConfirmLinkRequest["profile"],
  ): Promise<DeviceId> {
    this.initialize();
    await directory(this.env).remember(accountId);
    const now = Date.now();
    const again =
      installation === undefined ? undefined : this.rows().find((row) => row.installation === installation);
    const deviceId = (again?.id ?? randomToken(16)) as DeviceId;
    const build = {
      kind: device.kind,
      headless: device.headless ?? null,
      platform: device.platform,
      channel: device.channel,
      version: device.version,
      rpcVersion: device.rpcVersion ?? null,
      secretHash,
    };
    if (again === undefined) {
      this.write(
        this.db.insert(tables.devices).values({
          ...build,
          id: deviceId,
          name: device.name,
          createdAt: now,
          approvedAt: now,
          installation: installation ?? null,
        }),
      );
    } else {
      this.write(this.db.update(tables.devices).set(build).where(eq(tables.devices.id, deviceId)));
      // A connection still on the old secret isn't valid anymore.
      for (const socket of this.ctx.getWebSockets(deviceId)) signOut(socket, "invalid");
    }
    const who = {
      name: profile.name ?? null,
      email: profile.email ?? null,
      imageUrl: profile.imageUrl ?? null,
    };
    this.db
      .insert(tables.profile)
      .values({ id: 1, accountId, ...who })
      .onConflictDoUpdate({ target: tables.profile.id, set: who })
      .run();
    this.broadcast();
    return deviceId;
  }

  /** Who the account belongs to, as the sign-in page last reported it. */
  profile(): AccountProfile | undefined {
    const row = this.db.select().from(tables.profile).where(eq(tables.profile.id, 1)).get();
    if (row === undefined) return undefined;
    return {
      id: row.accountId as AccountId,
      ...(row.name === null ? {} : { name: row.name }),
      ...(row.email === null ? {} : { email: row.email }),
      ...(row.imageUrl === null ? {} : { imageUrl: row.imageUrl }),
    };
  }

  /** A device's WebSocket, authenticated by the credential it offers as a subprotocol. */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected a WebSocket", { status: 426 });
    }
    const credential = credentialFromProtocols(request.headers.get("Sec-WebSocket-Protocol"));
    const row = credential === undefined ? undefined : this.row(credential.deviceId);
    if (credential !== undefined && row === undefined) {
      return refusedSocket("removed");
    }
    if (credential === undefined || row === undefined || !(await this.verify(row, credential))) {
      return refusedSocket("invalid");
    }

    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    const connection = randomToken(12);
    // Tagged by device and by connection, so a tunnelled frame finds its socket without reading
    // every other socket's attachment.
    this.ctx.acceptWebSocket(server, [row.id, connectionTag(connection)]);
    server.serializeAttachment({
      deviceId: row.id,
      connection,
      connectedAt: Date.now(),
    } satisfies Attachment);
    this.touch(row.id);
    // A desktop may have updated since it signed in; the browsers driving it follow its build.
    const build = buildFromQuery(new URL(request.url).searchParams);
    if (build !== undefined) {
      this.write(
        this.db
          .update(tables.devices)
          .set({
            version: build.version,
            rpcVersion: build.rpcVersion ?? null,
            headless: build.headless ?? null,
          })
          .where(eq(tables.devices.id, row.id)),
      );
    }
    this.broadcast();
    this.welcome(server, row);
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": RELAY_PROTOCOL },
    });
  }

  /** A tunnelled frame, passed on unread to the connection it's for; or sync, or push. */
  override async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string" || message === "ping") return;
    const frame = Option.getOrUndefined(decodeDeviceMessage(message));
    const self = this.attachment(socket);
    if (frame === undefined || self === undefined) return;
    switch (frame._tag) {
      case "Send":
      case "Close":
        break;
      case "Presence":
      case "Notify":
      case "PushSubscribe":
      case "PushUnsubscribe":
        return this.push(socket, self, frame);
      case "OfferAssistants":
      case "AssistantReply":
        return this.assistantMessage(socket, self, frame);
      default:
        return this.sync(socket, self, frame);
    }
    const rows = this.rows();
    const tag = "device" in frame.to ? frame.to.device : connectionTag(frame.to.connection);
    let live = this.live(undefined, tag);
    // Sockets accepted before connections were tagged are found only by reading every one.
    if (live.length === 0 && "connection" in frame.to) live = this.live();
    const route = routeFrame(
      rows.find((row) => row.id === self.deviceId),
      frame.to,
      rows,
      live.map(({ attachment }) => attachment),
    );
    if ("undeliverable" in route) {
      if (frame._tag === "Send")
        send(socket, { _tag: "Undeliverable", channel: frame.channel, reason: route.undeliverable });
      return;
    }
    const target = live.find(({ attachment }) => attachment.connection === route.to.connection)?.socket;
    if (target === undefined) return;
    const from = { device: self.deviceId as DeviceId, connection: self.connection as ConnectionId };
    forwardFrame(
      frame,
      from,
      { device: route.to.deviceId as DeviceId, connection: route.to.connection as ConnectionId },
      socket,
      target,
    );
  }

  override webSocketClose(socket: WebSocket, code: number, reason: string): void {
    this.closed(socket);
    try {
      socket.close(code, reason);
    } catch {
      // Already closed.
    }
  }

  override webSocketError(socket: WebSocket): void {
    this.closed(socket);
  }

  async rename(credential: Credential, targetId: DeviceId, name: string): Promise<Outcome> {
    return this.manage(credential, targetId, (target) => {
      this.write(this.db.update(tables.devices).set({ name }).where(eq(tables.devices.id, target.id)));
    });
  }

  /** Removes a device, signing it out. Its sockets close. */
  async remove(credential: Credential, targetId: DeviceId): Promise<Outcome> {
    return this.manage(credential, targetId, (target) => this.drop(target));
  }

  /** Takes a device out of the account, and a machine's threads out of the cloud; they stay on it. */
  private drop(target: DeviceRow) {
    this.write(this.db.delete(tables.devices).where(eq(tables.devices.id, target.id)));
    this.db.delete(tables.push).where(eq(tables.push.device, target.id)).run();
    for (const socket of this.ctx.getWebSockets(target.id)) signOut(socket, "removed");
    const machine = eq(tables.threads.machine, target.id);
    const gone = this.db.select({ thread: tables.threads.thread }).from(tables.threads).where(machine).all();
    this.db.delete(tables.eventBatches).where(eq(tables.eventBatches.machine, target.id)).run();
    this.deleteThreadState(target.id);
    this.db.delete(tables.threadActions).where(eq(tables.threadActions.machine, target.id)).run();
    forgetMachineRead(this.db, target.id);
    this.db.delete(tables.threads).where(machine).run();
    const removals = gone.map(({ thread }) => ({
      machine: target.id as DeviceId,
      threadId: thread as ThreadId,
    }));
    for (const removed of byteBatches(removals))
      this.toDevices({ _tag: "ThreadsChanged", threads: [], removed });
  }

  /** Any device of the account may rename or remove any other. */
  private async manage(
    credential: Credential,
    targetId: DeviceId,
    apply: (target: DeviceRow) => void,
  ): Promise<Outcome> {
    const actor = this.row(credential.deviceId);
    if (actor === undefined || !(await this.verify(actor, credential))) {
      return refused(401, "This device isn't signed in to the account.");
    }
    const target = this.row(targetId);
    if (target === undefined) return refused(404, "That device isn't part of your account anymore.");
    apply(target);
    this.broadcast();
    return done;
  }

  /** A thread's events from the cloud copy, for a device of the account. */
  async threadEvents(
    credential: Credential,
    machine: DeviceId,
    threadId: ThreadId,
    page?: { readonly before?: number; readonly state?: CloudThreadStateView },
  ): Promise<Outcome | string | ReadableStream<Uint8Array>> {
    const reader = this.row(credential.deviceId);
    if (reader === undefined || !(await this.verify(reader, credential))) {
      return refused(401, "This device isn't signed in to the account.");
    }
    if (page?.state !== undefined) {
      const state = new CloudThreadState(this.db, machine, threadId);
      const view = page.state;
      return JSON.stringify({
        events: this.ctx.storage.transactionSync(() => state.read(view)),
        more: false,
      });
    }
    if (page !== undefined) {
      // Read one immutable upload (at most 900 kB), never all batches of a thread. The cursor is
      // an event's append position, so a page can finish partway through a large upload.
      const [batch] = this.db
        .select()
        .from(tables.eventBatches)
        .where(
          and(
            this.batchesOf(machine, threadId),
            page.before === undefined ? undefined : lt(tables.eventBatches.start, page.before),
          ),
        )
        .orderBy(desc(tables.eventBatches.start))
        .limit(1)
        .all();
      if (batch === undefined) return JSON.stringify({ events: [], more: false });
      return JSON.stringify(cloudHistorySlice(batch, page.before));
    }
    // Older clients read the whole thread at once. Stream it an upload at a time, up to the events
    // stored when it was asked for: what is appended meanwhile isn't part of this reading.
    const through =
      this.db
        .select({ events: tables.threads.events })
        .from(tables.threads)
        .where(this.threadOf(machine, threadId))
        .get()?.events ?? 0;
    let after = -1;
    return historyStream(() => {
      if (after >= through) return undefined;
      const batch = this.db
        .select({ start: tables.eventBatches.start, events: tables.eventBatches.events })
        .from(tables.eventBatches)
        .where(
          and(
            this.batchesOf(machine, threadId),
            gt(tables.eventBatches.start, after),
            lt(tables.eventBatches.start, through),
          ),
        )
        .orderBy(asc(tables.eventBatches.start))
        .limit(1)
        .get();
      if (batch === undefined) return undefined;
      after = batch.start;
      return batch.events;
    });
  }

  /** A desktop keeping its threads' copy current, or a device saying what was seen. */
  private sync(socket: WebSocket, self: Attachment, message: SyncMessage) {
    const sender = this.row(self.deviceId);
    if (sender === undefined) return;
    const machine = sender.id as DeviceId;
    const now = Date.now();
    switch (message._tag) {
      case "SyncThreads": {
        if (sender.kind !== "desktop" || message.threads.length === 0) return;
        const pending = new Map(
          this.db
            .select()
            .from(tables.threadActions)
            .where(eq(tables.threadActions.machine, machine))
            .all()
            .map((row) => [row.thread, row]),
        );
        const applied: Array<ThreadOverview> = [];
        for (const incoming of message.threads) {
          const queued = pending.get(incoming.thread.id);
          // A queued delete wins until the owning machine confirms it deleted the thread locally.
          if (queued?.action === "delete") continue;
          const overview = boundedOverview(
            queued === undefined ? incoming : withArchivedState(incoming, queued.action, queued.at),
          );
          if (saveOverview(this.db, machine, overview, now)) applied.push(overview);
        }
        if (applied.length === 0) return;
        for (const threads of byteBatches(applied.map((overview) => ({ machine, overview }))))
          this.toDevices({ _tag: "ThreadsChanged", threads, removed: [] }, self.connection);
        return;
      }
      case "SyncRemoved": {
        if (sender.kind !== "desktop" || message.threadIds.length === 0) return;
        for (const threadId of message.threadIds) {
          this.db.delete(tables.eventBatches).where(this.batchesOf(machine, threadId)).run();
          this.deleteThreadState(machine, threadId);
          this.db.delete(tables.threads).where(this.threadOf(machine, threadId)).run();
          this.db.delete(tables.threadActions).where(this.actionOf(machine, threadId)).run();
          forgetRead(this.db, threadId);
        }
        for (const removed of byteBatches(message.threadIds.map((threadId) => ({ machine, threadId }))))
          this.toDevices({ _tag: "ThreadsChanged", threads: [], removed }, self.connection);
        return;
      }
      case "SyncEvents": {
        if (sender.kind !== "desktop") return;
        const thread = this.threadOf(machine, message.threadId);
        const stored = this.db
          .select({ events: tables.threads.events, stateEvents: tables.threads.stateEvents })
          .from(tables.threads)
          .where(thread)
          .get();
        // Events wait for their thread's overview, which the machine sends first.
        if (stored === undefined)
          return send(socket, { _tag: "SyncAccepted", threadId: message.threadId, count: 0 });
        const { keep, count } = appendBatch(stored.events, message.start, message.events);
        if (keep.length > 0) {
          this.ctx.storage.transactionSync(() => {
            let stateEvents = stored.stateEvents;
            const state = new CloudThreadState(this.db, machine, message.threadId);
            // Older desktops budgeted by UTF-16 length. Repartition the accepted suffix in
            // the same transaction as its projections and cursor, keeping all append positions.
            for (const { start, events: batch } of eventUploadRows(stored.events, keep)) {
              const events = JSON.stringify(batch);
              this.db
                .insert(tables.eventBatches)
                .values({ machine, thread: message.threadId, start, events })
                .run();
              stateEvents = state.append(start, stateEvents, batch);
            }
            this.db.update(tables.threads).set({ events: count, stateEvents }).where(thread).run();
          });
        }
        return send(socket, { _tag: "SyncAccepted", threadId: message.threadId, count });
      }
      case "MarkRead": {
        if (message.entries.length === 0) return;
        const { readState } = tables;
        for (const { threadId, seenAt } of message.entries) {
          this.db
            .insert(readState)
            .values({ thread: threadId, seenAt })
            .onConflictDoUpdate({
              target: readState.thread,
              set: { seenAt: sql`max(${readState.seenAt}, excluded.seen_at)` },
            })
            .run();
        }
        // Every device hears it, the sender too: its other windows and its own list keep up.
        for (const entries of byteBatches(message.entries)) this.toDevices({ _tag: "ReadChanged", entries });
        return;
      }
      case "SaveDrafts": {
        const { drafts } = tables;
        const accepted: Array<DraftEntry> = [];
        const lost: Array<DraftEntry> = [];
        for (const entry of message.drafts) {
          const draft = entry.draft === undefined ? null : JSON.stringify(entry.draft);
          if (draft !== null && utf8Bytes(draft) > MAX_DRAFT_BYTES) continue;
          const saved = { draft, updatedAt: entry.updatedAt };
          const written = this.db
            .insert(drafts)
            .values({ key: entry.key, ...saved })
            .onConflictDoUpdate({
              target: drafts.key,
              set: saved,
              setWhere: sql`excluded.updated_at > ${drafts.updatedAt}`,
            })
            .run().rowsWritten;
          if (written > 0) {
            accepted.push(entry);
            continue;
          }
          const newer = this.draftRows(eq(drafts.key, entry.key))[0];
          if (newer !== undefined && newer.updatedAt > entry.updatedAt) lost.push(newer);
        }
        this.db
          .delete(drafts)
          .where(and(isNull(drafts.draft), lt(drafts.updatedAt, now - GONE_DRAFTS_KEPT_MS)))
          .run();
        // The sender has its own edits already; it hears only of the ones they lost to.
        for (const drafts of byteBatches(lost)) send(socket, { _tag: "DraftsChanged", drafts });
        for (const drafts of byteBatches(accepted))
          this.toDevices({ _tag: "DraftsChanged", drafts }, self.connection);
        return;
      }
      case "SaveTasks": {
        const { tasks } = tables;
        const accepted: Array<TaskEntry> = [];
        const lost: Array<TaskEntry> = [];
        for (const entry of message.tasks) {
          const task = entry.task === undefined ? null : JSON.stringify(entry.task);
          if (task !== null && utf8Bytes(task) > MAX_TASK_BYTES) continue;
          const saved = { task, updatedAt: entry.updatedAt };
          const written = this.db
            .insert(tasks)
            .values({ id: entry.id, ...saved })
            .onConflictDoUpdate({
              target: tasks.id,
              set: saved,
              setWhere: sql`excluded.updated_at > ${tasks.updatedAt}`,
            })
            .run().rowsWritten;
          if (written > 0) {
            accepted.push(entry);
            continue;
          }
          const newer = this.taskRows(eq(tasks.id, entry.id))[0];
          if (newer !== undefined && newer.updatedAt > entry.updatedAt) lost.push(newer);
        }
        this.db
          .delete(tasks)
          .where(and(isNull(tasks.task), lt(tasks.updatedAt, now - GONE_DRAFTS_KEPT_MS)))
          .run();
        // As with drafts: the sender hears only of the edits its own lost to.
        for (const tasks of byteBatches(lost)) send(socket, { _tag: "TasksChanged", tasks });
        for (const tasks of byteBatches(accepted))
          this.toDevices({ _tag: "TasksChanged", tasks }, self.connection);
        return;
      }
      case "ThreadAction": {
        const target = this.row(message.machine);
        if (target?.kind !== "desktop") return;
        const { threadActions } = tables;
        this.db
          .insert(threadActions)
          .values({ machine: message.machine, thread: message.threadId, action: message.action, at: now })
          .onConflictDoUpdate({
            target: [threadActions.machine, threadActions.thread],
            set: { action: message.action, at: now },
          })
          .run();
        if (message.action === "delete") {
          this.db.delete(tables.eventBatches).where(this.batchesOf(message.machine, message.threadId)).run();
          this.deleteThreadState(message.machine, message.threadId);
          this.db.delete(tables.threads).where(this.threadOf(message.machine, message.threadId)).run();
          forgetRead(this.db, message.threadId);
          // Every device hears it, the sender too, so its list updates immediately.
          this.toDevices({
            _tag: "ThreadsChanged",
            threads: [],
            removed: [{ machine: message.machine, threadId: message.threadId }],
          });
        } else {
          const row = this.db
            .select({ overview: tables.threads.overview })
            .from(tables.threads)
            .where(this.threadOf(message.machine, message.threadId))
            .get();
          if (row !== undefined) {
            const overview = boundedOverview(
              withArchivedState(JSON.parse(row.overview) as ThreadOverview, message.action, now),
            );
            this.db
              .update(tables.threads)
              .set({ overview: JSON.stringify(overview), updatedAt: now })
              .where(this.threadOf(message.machine, message.threadId))
              .run();
            this.toDevices({
              _tag: "ThreadsChanged",
              threads: [{ machine: message.machine, overview }],
              removed: [],
            });
          }
        }
        const pending: PendingThreadAction = {
          threadId: message.threadId,
          action: message.action,
          at: now,
        };
        for (const live of this.live()) {
          if (live.attachment.deviceId === message.machine) {
            send(live.socket, { _tag: "PendingThreadActions", actions: [pending] });
          }
        }
        return;
      }
      case "ThreadActionDone": {
        if (sender.kind !== "desktop") return;
        this.db
          .delete(tables.threadActions)
          .where(and(this.actionOf(machine, message.threadId), lte(tables.threadActions.at, message.at)))
          .run();
        return;
      }
    }
  }

  /** Tasks as devices see them, those `where` picks. */
  private taskRows(where?: SQL): Array<TaskEntry> {
    return this.db
      .select()
      .from(tables.tasks)
      .where(where)
      .all()
      .map((row) => ({
        id: row.id,
        updatedAt: row.updatedAt,
        ...(row.task === null ? {} : { task: JSON.parse(row.task) as Exclude<TaskEntry["task"], undefined> }),
      }));
  }

  /** Drafts as devices see them, those `where` picks. */
  private draftRows(where?: SQL): Array<DraftEntry> {
    return this.db
      .select()
      .from(tables.drafts)
      .where(where)
      .all()
      .map((row) => ({
        key: row.key,
        updatedAt: row.updatedAt,
        ...(row.draft === null
          ? {}
          : { draft: JSON.parse(row.draft) as Exclude<DraftEntry["draft"], undefined> }),
      }));
  }

  /** A window saying what it shows, a machine saying a thread needs the user, a browser's push settings. */
  private async push(socket: WebSocket, self: Attachment, message: PushMessage) {
    const sender = this.row(self.deviceId);
    if (sender === undefined) return;
    switch (message._tag) {
      case "Presence": {
        socket.serializeAttachment({
          deviceId: self.deviceId,
          connection: self.connection,
          connectedAt: self.connectedAt,
          visible: message.visible,
          ...(self.assistants === true ? { assistants: true } : {}),
          ...(message.viewing === undefined
            ? {}
            : { viewing: threadKey(message.viewing.machine, message.viewing.threadId) }),
          presenceAt: Date.now(),
        } satisfies Attachment);
        return;
      }
      case "PushSubscribe": {
        if (sender.kind !== "browser") return;
        const before = this.pushRows().find((row) => row.device === sender.id);
        const kinds = JSON.stringify(message.kinds);
        const subscription = {
          endpoint: message.subscription.endpoint,
          p256dh: message.subscription.keys.p256dh,
          auth: message.subscription.keys.auth,
          kinds,
          updatedAt: Date.now(),
        };
        this.db
          .insert(tables.push)
          .values({ device: sender.id, ...subscription })
          .onConflictDoUpdate({ target: tables.push.device, set: subscription })
          .run();
        // A browser renews its subscription each time it opens; only a change of kinds is news.
        if (before?.kinds !== kinds) this.broadcast();
        return;
      }
      case "PushUnsubscribe": {
        const removed = this.db.delete(tables.push).where(eq(tables.push.device, sender.id)).run();
        if (removed.rowsWritten > 0) this.broadcast();
        return;
      }
      case "Notify": {
        if (sender.kind !== "desktop") return;
        return this.notify(sender, message);
      }
    }
  }

  /** Sends a thread's notification to every browser that wants it and isn't looking already. */
  private async notify(machine: DeviceRow, message: Extract<PushMessage, { readonly _tag: "Notify" }>) {
    const vapid = vapidKeys(this.env);
    if (vapid === undefined) return;
    const now = Date.now();
    const rows = this.rows();
    const showing = this.live().flatMap(({ socket, attachment }) =>
      isShowing(attachment, this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? 0, now)
        ? [attachment]
        : [],
    );
    const key = message.threadId === undefined ? undefined : threadKey(machine.id, message.threadId);
    const targets = recipients(message.kind, key, this.pushRows(), rows, showing);
    if (targets.length === 0) return;
    // The computer is named once the account has more than one.
    const desktops = rows.filter((row) => row.kind === "desktop");
    const payload = JSON.stringify({
      kind: message.kind,
      machine: machine.id as DeviceId,
      ...(message.threadId === undefined ? {} : { threadId: message.threadId }),
      title: message.title.trim() || (message.kind === "limit" ? "Usage limit" : "Untitled thread"),
      body: notificationBody(message.kind, message.detail, desktops.length > 1 ? machine.name : undefined),
    } satisfies PushPayload);
    const options = {
      ttl: PUSH_TTL_S,
      urgency: message.kind === "needsYou" ? "high" : "normal",
      // A newer warning about a meter replaces one the push service still holds for it.
      topic: await pushTopic(key ?? `${machine.id}:limit:${message.title}`),
    } as const;
    const results = await Promise.all(
      targets.map((row) =>
        sendPush(
          { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
          payload,
          vapid,
          options,
        ).catch((error: unknown) => {
          console.error("A push failed", error);
          return "failed" as const;
        }),
      ),
    );
    // A subscription its push service no longer knows is gone for good: the browser turned it off.
    const gone = targets.filter((_, index) => results[index] === "gone");
    for (const row of gone) this.db.delete(tables.push).where(eq(tables.push.device, row.device)).run();
    if (gone.length > 0) this.broadcast();
  }

  private pushRows(): Array<PushRow> {
    return this.db.select().from(tables.push).all();
  }

  /** What a device gets on connecting: the account's threads, and for a desktop, its cursors. */
  private welcome(socket: WebSocket, device: DeviceRow) {
    const sql = this.ctx.storage.sql;
    if (device.kind === "desktop") {
      let last: { thread: string; events: number }[] = [];
      const counts = () => Object.fromEntries(last.map((row) => [row.thread, row.events]));
      const own = sql.exec<{ thread: string; events: number }>(
        "SELECT thread, events FROM threads WHERE machine = ?",
        device.id,
      );
      for (const batch of byteBatches(own)) {
        if (last.length > 0) send(socket, { _tag: "SyncCursors", threads: counts(), more: true });
        last = batch;
      }
      send(socket, { _tag: "SyncCursors", threads: counts() });
      const actions = this.db
        .select()
        .from(tables.threadActions)
        .where(eq(tables.threadActions.machine, device.id))
        .all()
        .map((row): PendingThreadAction => ({
          threadId: row.thread as ThreadId,
          action: row.action,
          at: row.at,
        }));
      for (const batch of byteBatches(actions))
        send(socket, { _tag: "PendingThreadActions", actions: batch });
    }
    // Every overview and draft of the account goes out as it's stored, without parsing each to send it.
    for (const json of accountThreadsJson(
      sql.exec<{ machine: string; overview: string }>("SELECT machine, overview FROM threads"),
      sql.exec<{ threadId: ThreadId; seenAt: number }>(
        "SELECT thread AS threadId, seen_at AS seenAt FROM read_state",
      ),
    ))
      sendJson(socket, json);
    for (const json of accountDraftsJson(
      sql.exec<{ key: string; updatedAt: number; draft: string | null }>(
        "SELECT key, updated_at AS updatedAt, draft FROM drafts",
      ),
    ))
      sendJson(socket, json);
    for (const json of accountTasksJson(
      sql.exec<{ id: string; updatedAt: number; task: string | null }>(
        "SELECT id, updated_at AS updatedAt, task FROM tasks",
      ),
    ))
      sendJson(socket, json);
  }

  /** Sends every device's sockets a message, but for the connection it came from. */
  private toDevices(message: RelayMessage, except?: string) {
    for (const { socket, attachment } of this.live()) {
      if (attachment.connection !== except) send(socket, message);
    }
  }

  private async verify(row: DeviceRow, credential: Credential): Promise<boolean> {
    return (await hashSecret(credential.secret)) === row.secretHash;
  }

  /** Runs a write to the devices table. */
  private write(query: { run(): unknown }) {
    query.run();
    this.cached = undefined;
  }

  private rows(): Array<DeviceRow> {
    this.cached ??= this.db.select().from(tables.devices).orderBy(asc(tables.devices.createdAt)).all();
    return this.cached;
  }

  private row(id: string): DeviceRow | undefined {
    return this.rows().find((row) => row.id === id);
  }

  private touch(deviceId: string) {
    this.write(
      this.db.update(tables.devices).set({ lastSeenAt: Date.now() }).where(eq(tables.devices.id, deviceId)),
    );
  }

  private threadOf(machine: string, threadId: string) {
    return and(eq(tables.threads.machine, machine), eq(tables.threads.thread, threadId));
  }

  private actionOf(machine: string, threadId: string) {
    return and(eq(tables.threadActions.machine, machine), eq(tables.threadActions.thread, threadId));
  }

  private deleteThreadState(machine: string, thread?: string) {
    const { stateBatches, stateChunks } = tables;
    this.db
      .delete(stateBatches)
      .where(
        and(
          eq(stateBatches.machine, machine),
          thread === undefined ? undefined : eq(stateBatches.thread, thread),
        ),
      )
      .run();
    this.db
      .delete(stateChunks)
      .where(
        and(
          eq(stateChunks.machine, machine),
          thread === undefined ? undefined : eq(stateChunks.thread, thread),
        ),
      )
      .run();
  }

  private batchesOf(machine: string, threadId: string) {
    return and(eq(tables.eventBatches.machine, machine), eq(tables.eventBatches.thread, threadId));
  }

  private attachment(socket: WebSocket): Attachment | undefined {
    return (socket.deserializeAttachment() as Attachment | null) ?? undefined;
  }

  /** Every device socket, or those tagged `tag`, with what it carries; `closing` no longer counts. */
  private live(closing?: WebSocket, tag?: string) {
    return this.ctx.getWebSockets(tag).flatMap((socket) => {
      const attachment = this.attachment(socket);
      return socket === closing || attachment === undefined ? [] : [{ socket, attachment }];
    });
  }

  private closed(socket: WebSocket) {
    const attachment = this.attachment(socket);
    if (attachment === undefined) return;
    for (const [id, call] of this.pending) {
      if (call.connection !== attachment.connection) continue;
      this.pending.delete(id);
      call.settle({ _tag: "Refused", message: "The computer went offline before it answered." });
    }
    this.touch(attachment.deviceId);
    this.broadcast(socket);
    // Channels with this connection end with it.
    for (const other of this.live(socket)) {
      send(other.socket, { _tag: "Gone", connection: attachment.connection as ConnectionId });
    }
  }

  /** Sends every connected device the account's state; `closing` no longer counts as connected. */
  private broadcast(closing?: WebSocket) {
    const profile = this.profile();
    if (profile === undefined) return;
    const rows = this.rows();
    const notifications = new Map<string, ReadonlyArray<NotificationKind>>(
      this.pushRows().map((row) => [row.device, kindsOf(row)]),
    );
    const attached = this.live(closing);
    const online = new Set(attached.map(({ attachment }) => attachment.deviceId));
    const byId = new Map(rows.map((row) => [row.id, row]));
    const sendTo = stateSender(rows, online, profile, notifications);
    for (const { socket, attachment } of attached) {
      const self = byId.get(attachment.deviceId);
      if (self === undefined) {
        signOut(socket, "removed");
        continue;
      }
      sendTo(socket, self, attachment.connection);
    }
  }

  // ---- Assistants ----------------------------------------------------------------------------

  /** A desktop saying whether it takes assistants' calls, or answering one. */
  private assistantMessage(socket: WebSocket, self: Attachment, message: AssistantMessage) {
    const sender = this.row(self.deviceId);
    if (sender?.kind !== "desktop") return;
    switch (message._tag) {
      case "OfferAssistants": {
        const { assistants: _, ...rest } = self;
        socket.serializeAttachment({
          ...rest,
          ...(message.enabled ? { assistants: true } : {}),
        } satisfies Attachment);
        return;
      }
      case "AssistantReply": {
        const call = this.pending.get(message.id);
        // Only the connection that was asked answers.
        if (call === undefined || call.connection !== self.connection) return;
        this.pending.delete(message.id);
        call.settle(message.result);
        return;
      }
    }
  }

  /**
   * The user allowed an assistant in, on the approval page: a new grant, waiting with the code the
   * assistant redeems for its tokens. Grants whose code was never redeemed go.
   */
  async approveAssistant(
    accountId: AccountId,
    client: { readonly id: string; readonly name: string },
    redirectUri: string,
    codeChallenge: string,
  ): Promise<GrantToken> {
    this.initialize();
    await directory(this.env).remember(accountId);
    const now = Date.now();
    const { assistants } = tables;
    this.db
      .delete(assistants)
      .where(and(isNull(assistants.accessHash), lt(assistants.codeExpiresAt, now)))
      .run();
    const token: GrantToken = { accountId, grantId: randomToken(12), secret: randomToken(32) };
    this.db
      .insert(assistants)
      .values({
        id: token.grantId,
        name: client.name,
        clientId: client.id,
        redirectUri,
        createdAt: now,
        codeHash: await hashSecret(token.secret),
        codeChallenge,
        codeExpiresAt: now + CODE_TTL_MS,
      })
      .run();
    return token;
  }

  private grant(grantId: string) {
    return this.db.select().from(tables.assistants).where(eq(tables.assistants.id, grantId)).get();
  }

  /** The assistant redeems the code its approval handed it, proving it asked with PKCE. */
  async redeemAssistant(
    code: GrantToken,
    clientId: string,
    redirectUri: string | undefined,
    verifier: string,
  ): Promise<Tokens | OAuthError> {
    return exchangeAssistantToken(this.db, code, { kind: "code", clientId, redirectUri, verifier });
  }

  /** New tokens for a refresh token, which stops working once used. */
  async refreshAssistant(refresh: GrantToken, clientId: string | undefined): Promise<Tokens | OAuthError> {
    return exchangeAssistantToken(this.db, refresh, { kind: "refresh", clientId });
  }

  /**
   * A message to the MCP endpoint, from the assistant `access` belongs to: the JSON-RPC answer as
   * JSON, none when there is nothing to answer, or `unauthorized` when the token isn't one (any more).
   */
  async assistantMcp(
    access: GrantToken,
    body: unknown,
  ): Promise<{ readonly answer: string | undefined } | "unauthorized"> {
    const row = this.grant(access.grantId);
    if (
      row === undefined ||
      row.accessHash === null ||
      (row.accessExpiresAt ?? 0) < Date.now() ||
      (await hashSecret(access.secret)) !== row.accessHash
    )
      return "unauthorized";
    const now = Date.now();
    // Written once a minute at most: every call of a busy assistant needn't write.
    if ((row.lastUsedAt ?? 0) < now - 60_000)
      this.db
        .update(tables.assistants)
        .set({ lastUsedAt: now })
        .where(eq(tables.assistants.id, row.id))
        .run();
    const answer = await handleMcp(body, this.desk(row.name));
    return { answer: answer === undefined ? undefined : JSON.stringify(answer) };
  }

  /** What an assistant's tools reach in this account. */
  private desk(assistant: string): AssistantDesk {
    return {
      computers: () => this.computers(),
      threads: () => this.threadSummaries(),
      messages: (machine, threadId, limit = THREAD_MESSAGES) => {
        const thread = this.db
          .select({ overview: tables.threads.overview })
          .from(tables.threads)
          .where(this.threadOf(machine, threadId))
          .get();
        if (thread === undefined) return [];
        const target = Math.max(1, limit);
        // The latest batches hold the latest messages: read back from the end until there are
        // enough, or as much as one reading may parse.
        let events: Array<unknown> = [];
        let read = 0;
        let messages = threadMessages(thread.overview, events, target);
        for (let offset = 0; messages.length < target && read < MAX_READ_BYTES; offset += 4) {
          const batches = this.db
            .select({ events: tables.eventBatches.events })
            .from(tables.eventBatches)
            .where(this.batchesOf(machine, threadId))
            .orderBy(desc(tables.eventBatches.start))
            .limit(4)
            .offset(offset)
            .all();
          if (batches.length === 0) break;
          for (const batch of batches) {
            read += utf8Bytes(batch.events);
            try {
              events = [...(JSON.parse(batch.events) as Array<unknown>), ...events];
            } catch {
              // A batch that isn't JSON holds nothing to read.
            }
          }
          messages = threadMessages(thread.overview, events, target);
        }
        return messages;
      },
      call: (computer, request) => this.callDesktop(computer, assistant, request),
    };
  }

  private computers(): ReadonlyArray<Computer> {
    const live = this.live();
    return this.rows()
      .filter((row) => row.kind === "desktop")
      .map((row) => {
        const sockets = live.filter(({ attachment }) => attachment.deviceId === row.id);
        return {
          id: row.id as DeviceId,
          name: row.name,
          online: sockets.length > 0,
          takesAssistants: sockets.some(({ attachment }) => attachment.assistants === true),
        };
      });
  }

  private threadSummaries(): ReadonlyArray<ThreadSummary> {
    const { machine, overview } = tables.threads;
    return this.db
      .select({ machine, overview })
      .from(tables.threads)
      .all()
      .flatMap((row) => threadSummary(row.machine as DeviceId, row.overview) ?? []);
  }

  /** Asks the desktop's newest connection that takes assistants, and waits for its answer. */
  private callDesktop(
    computer: Computer,
    assistant: string,
    request: AssistantRequest,
  ): Promise<AssistantResult> {
    const target = this.live()
      .filter(({ attachment }) => attachment.deviceId === computer.id && attachment.assistants === true)
      .toSorted((a, b) => b.attachment.connectedAt - a.attachment.connectedAt)[0];
    if (target === undefined)
      return Promise.resolve({
        _tag: "Refused",
        message: `${computer.name} no longer allows remote MCP.`,
      });
    const id = randomToken(16);
    return new Promise<AssistantResult>((resolve) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        resolve({
          _tag: "Refused",
          message: `${computer.name} didn't answer in time. Its Cerium may need updating, or be busy.`,
        });
      }, ASSISTANT_CALL_MS);
      this.pending.set(id, {
        connection: target.attachment.connection,
        settle: (result) => {
          clearTimeout(timer);
          resolve(result);
        },
      });
      send(target.socket, { _tag: "AssistantCall", id, assistant, request });
    });
  }

  /** The account's connected assistants, for a device's Settings. */
  async listAssistants(credential: Credential): Promise<Outcome | ConnectedAssistants> {
    const reader = this.row(credential.deviceId);
    if (reader === undefined || !(await this.verify(reader, credential))) {
      return refused(401, "This device isn't signed in to the account.");
    }
    const rows = this.db
      .select()
      .from(tables.assistants)
      .where(isNotNull(tables.assistants.refreshHash))
      .orderBy(asc(tables.assistants.createdAt))
      .all();
    return {
      assistants: rows.map((row) => ({
        id: row.id,
        name: row.name,
        site: siteOf(row.redirectUri),
        connectedAt: row.createdAt,
        ...(row.lastUsedAt === null ? {} : { lastUsedAt: row.lastUsedAt }),
      })),
    };
  }

  /** Disconnects an assistant: its tokens stop working at once. */
  async disconnectAssistant(credential: Credential, grantId: string): Promise<Outcome> {
    const actor = this.row(credential.deviceId);
    if (actor === undefined || !(await this.verify(actor, credential))) {
      return refused(401, "This device isn't signed in to the account.");
    }
    const removed = this.db.delete(tables.assistants).where(eq(tables.assistants.id, grantId)).run();
    return removed.rowsWritten > 0 ? done : refused(404, "That app isn't connected anymore.");
  }

  /** Exports every user-facing record kept in the relay for this account as JSON. */
  async exportData(credential: Credential): Promise<Outcome | string> {
    const actor = this.row(credential.deviceId);
    if (actor === undefined || !(await this.verify(actor, credential))) {
      return refused(401, "This device isn't signed in to the account.");
    }
    return JSON.stringify(exportAccountSnapshot(this.db, Date.now()), null, 2);
  }

  /** Permanently deletes all synced data for this account and disconnects every device. */
  async deleteAccount(credential: Credential): Promise<Outcome> {
    const actor = this.row(credential.deviceId);
    if (actor === undefined || !(await this.verify(actor, credential))) {
      return refused(401, "This device isn't signed in to the account.");
    }
    for (const [id, call] of this.pending) {
      this.pending.delete(id);
      call.settle({ _tag: "Refused", message: "The account's synced data was deleted." });
    }
    for (const socket of this.ctx.getWebSockets()) signOut(socket, "removed");
    wipeAccountData(this.db);
    this.cached = undefined;
    await directory(this.env).forget(credential.accountId);
    return done;
  }
}
