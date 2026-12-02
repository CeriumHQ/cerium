import { asc } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import * as tables from "./schema.ts";

// Exporting and erasing every user-facing record stored in an Account Durable Object.
// Secret hashes (device secretHash, OAuth code/token hashes, Web Push keys) are excluded from exports.

const parseJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

const parseArray = (raw: string): ReadonlyArray<unknown> => {
  const parsed = parseJson(raw);
  return Array.isArray(parsed) ? parsed : [];
};

export interface AccountDataExport {
  readonly exportedAt: string;
  readonly profile: {
    readonly id: string;
    readonly name: string | null;
    readonly email: string | null;
    readonly imageUrl: string | null;
  } | null;
  readonly devices: ReadonlyArray<{
    readonly id: string;
    readonly kind: string;
    readonly headless: boolean | null;
    readonly name: string;
    readonly platform: string;
    readonly channel: string;
    readonly version: string;
    readonly rpcVersion: number | null;
    readonly createdAt: number;
    readonly lastSeenAt: number | null;
    readonly installation: string | null;
  }>;
  readonly threads: ReadonlyArray<{
    readonly machine: string;
    readonly threadId: string;
    readonly overview: unknown;
    readonly updatedAt: number;
    readonly events: ReadonlyArray<unknown>;
    readonly artifacts: ReadonlyArray<unknown>;
    readonly files: ReadonlyArray<unknown>;
  }>;
  readonly readState: ReadonlyArray<{ readonly thread: string; readonly seenAt: number }>;
  readonly pendingThreadActions: ReadonlyArray<{
    readonly machine: string;
    readonly thread: string;
    readonly action: string;
    readonly at: number;
  }>;
  readonly drafts: ReadonlyArray<{
    readonly key: string;
    readonly draft: unknown;
    readonly updatedAt: number;
  }>;
  readonly tasks: ReadonlyArray<{
    readonly id: string;
    readonly task: unknown;
    readonly updatedAt: number;
  }>;
  readonly pushSubscriptions: ReadonlyArray<{
    readonly device: string;
    readonly endpoint: string;
    readonly kinds: ReadonlyArray<unknown>;
    readonly updatedAt: number;
  }>;
  readonly connectedAssistants: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly clientId: string;
    readonly redirectUri: string;
    readonly createdAt: number;
    readonly lastUsedAt: number | null;
  }>;
}

/** Collects every user-facing record kept in the relay for this account, omitting credential hashes. */
export const exportAccountSnapshot = (db: DrizzleSqliteDODatabase, now: number): AccountDataExport => {
  const profileRow = db.select().from(tables.profile).get();
  const deviceRows = db.select().from(tables.devices).orderBy(asc(tables.devices.createdAt)).all();
  const threadRows = db.select().from(tables.threads).orderBy(asc(tables.threads.updatedAt)).all();
  const batchRows = db.select().from(tables.eventBatches).orderBy(asc(tables.eventBatches.start)).all();
  const stateRows = db.select().from(tables.stateBatches).orderBy(asc(tables.stateBatches.start)).all();
  const readRows = db.select().from(tables.readState).orderBy(asc(tables.readState.thread)).all();
  const actionRows = db.select().from(tables.threadActions).orderBy(asc(tables.threadActions.at)).all();
  const draftRows = db.select().from(tables.drafts).orderBy(asc(tables.drafts.key)).all();
  const taskRows = db.select().from(tables.tasks).orderBy(asc(tables.tasks.id)).all();
  const pushRows = db.select().from(tables.push).orderBy(asc(tables.push.device)).all();
  const assistantRows = db.select().from(tables.assistants).orderBy(asc(tables.assistants.createdAt)).all();

  const eventsByThread = new Map<string, Array<unknown>>();
  for (const row of batchRows) {
    const key = `${row.machine}:${row.thread}`;
    const list = eventsByThread.get(key) ?? [];
    list.push(...parseArray(row.events));
    eventsByThread.set(key, list);
  }

  const artifactsByThread = new Map<string, Array<unknown>>();
  const filesByThread = new Map<string, Array<unknown>>();
  for (const row of stateRows) {
    const key = `${row.machine}:${row.thread}`;
    const target = row.view === "artifacts" ? artifactsByThread : filesByThread;
    const list = target.get(key) ?? [];
    list.push(...parseArray(row.events));
    target.set(key, list);
  }

  return {
    exportedAt: new Date(now).toISOString(),
    profile:
      profileRow === undefined
        ? null
        : {
            id: profileRow.accountId,
            name: profileRow.name,
            email: profileRow.email,
            imageUrl: profileRow.imageUrl,
          },
    devices: deviceRows.map((row) => ({
      id: row.id,
      kind: row.kind,
      headless: row.headless,
      name: row.name,
      platform: row.platform,
      channel: row.channel,
      version: row.version,
      rpcVersion: row.rpcVersion,
      createdAt: row.createdAt,
      lastSeenAt: row.lastSeenAt,
      installation: row.installation,
    })),
    threads: threadRows.map((row) => {
      const key = `${row.machine}:${row.thread}`;
      return {
        machine: row.machine,
        threadId: row.thread,
        overview: parseJson(row.overview),
        updatedAt: row.updatedAt,
        events: eventsByThread.get(key) ?? [],
        artifacts: artifactsByThread.get(key) ?? [],
        files: filesByThread.get(key) ?? [],
      };
    }),
    readState: readRows.map((row) => ({ thread: row.thread, seenAt: row.seenAt })),
    pendingThreadActions: actionRows.map((row) => ({
      machine: row.machine,
      thread: row.thread,
      action: row.action,
      at: row.at,
    })),
    drafts: draftRows.map((row) => ({
      key: row.key,
      draft: row.draft === null ? null : parseJson(row.draft),
      updatedAt: row.updatedAt,
    })),
    tasks: taskRows.map((row) => ({
      id: row.id,
      task: row.task === null ? null : parseJson(row.task),
      updatedAt: row.updatedAt,
    })),
    pushSubscriptions: pushRows.map((row) => ({
      device: row.device,
      endpoint: row.endpoint,
      kinds: parseArray(row.kinds),
      updatedAt: row.updatedAt,
    })),
    connectedAssistants: assistantRows
      .filter((row) => row.refreshHash !== null)
      .map((row) => ({
        id: row.id,
        name: row.name,
        clientId: row.clientId,
        redirectUri: row.redirectUri,
        createdAt: row.createdAt,
        lastUsedAt: row.lastUsedAt,
      })),
  };
};

/** Permanently deletes every row from every synced table in the account's Durable Object. */
export const wipeAccountData = (db: DrizzleSqliteDODatabase): void => {
  db.delete(tables.eventBatches).run();
  db.delete(tables.stateBatches).run();
  db.delete(tables.stateChunks).run();
  db.delete(tables.threadActions).run();
  db.delete(tables.threads).run();
  db.delete(tables.readState).run();
  db.delete(tables.drafts).run();
  db.delete(tables.tasks).run();
  db.delete(tables.push).run();
  db.delete(tables.assistants).run();
  db.delete(tables.devices).run();
  db.delete(tables.profile).run();
};
