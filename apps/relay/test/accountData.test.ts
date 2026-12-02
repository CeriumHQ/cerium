/// <reference types="node" />

import { describe, expect, it } from "@effect/vitest";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { exportAccountSnapshot, wipeAccountData } from "../src/accountData.ts";
import * as tables from "../src/schema.ts";

const migrations = join(import.meta.dirname, "..", "migrations");

const fixture = () => {
  const sqlite = new DatabaseSync(":memory:");
  for (const folder of readdirSync(migrations)
    .filter((name) => /^\d/.test(name))
    .sort())
    sqlite.exec(readFileSync(join(migrations, folder, "migration.sql"), "utf8"));
  const db = drizzle({
    sql: {
      exec: (sql: string, ...bindings: ReadonlyArray<SQLInputValue>) => {
        const statement = sqlite.prepare(sql);
        if (!sql.startsWith("select")) return { rowsWritten: Number(statement.run(...bindings).changes) };
        const cursor = (raw: boolean) => {
          statement.setReturnArrays(raw);
          const result = statement.all(...bindings);
          return { toArray: () => result, next: () => ({ value: result[0] }) };
        };
        return { ...cursor(false), raw: () => cursor(true) };
      },
    },
  } as unknown as Parameters<typeof drizzle>[0]);
  return { sqlite, db };
};

describe("relay account data export and erasure", () => {
  it("exports every user-facing record while omitting credential hashes and unredeemed grants", () => {
    const { db } = fixture();
    db.insert(tables.profile)
      .values({ id: 1, accountId: "user_1", name: "Ada", email: "ada@example.com", imageUrl: null })
      .run();
    db.insert(tables.devices)
      .values({
        id: "dev_1",
        kind: "desktop",
        headless: false,
        name: "MacBook",
        platform: "darwin",
        channel: "stable",
        version: "1.0.0",
        rpcVersion: 65,
        secretHash: "super-secret-device-hash",
        createdAt: 100,
        lastSeenAt: 200,
        installation: "inst_1",
      })
      .run();
    db.insert(tables.threads)
      .values({
        machine: "dev_1",
        thread: "thr_1",
        overview: JSON.stringify({ title: "Fix legal audit" }),
        events: 2,
        updatedAt: 300,
      })
      .run();
    db.insert(tables.eventBatches)
      .values({
        machine: "dev_1",
        thread: "thr_1",
        start: 0,
        events: JSON.stringify([{ seq: 0, text: "hello" }]),
      })
      .run();
    db.insert(tables.stateBatches)
      .values([
        {
          machine: "dev_1",
          thread: "thr_1",
          view: "artifacts",
          start: 0,
          events: JSON.stringify([{ kind: "artifact", title: "Chart" }]),
        },
        {
          machine: "dev_1",
          thread: "thr_1",
          view: "files",
          start: 0,
          events: JSON.stringify([{ kind: "file", path: "README.md" }]),
        },
      ])
      .run();
    db.insert(tables.stateChunks).values({ machine: "dev_1", thread: "thr_1", part: 0, json: "{}" }).run();
    db.insert(tables.readState).values({ thread: "thr_1", seenAt: 350 }).run();
    db.insert(tables.threadActions)
      .values({ machine: "dev_1", thread: "thr_1", action: "archive", at: 360 })
      .run();
    db.insert(tables.drafts)
      .values({ key: "new", draft: JSON.stringify({ text: "draft" }), updatedAt: 400 })
      .run();
    db.insert(tables.tasks)
      .values({ id: "task_1", task: JSON.stringify({ title: "Review" }), updatedAt: 500 })
      .run();
    db.insert(tables.push)
      .values({
        device: "dev_1",
        endpoint: "https://push.example/1",
        p256dh: "secret-p256dh",
        auth: "secret-auth",
        kinds: JSON.stringify(["needsYou"]),
        updatedAt: 600,
      })
      .run();
    db.insert(tables.assistants)
      .values([
        {
          id: "grant_active",
          name: "Claude",
          clientId: "client_1",
          redirectUri: "https://claude.ai/callback",
          createdAt: 700,
          lastUsedAt: 750,
          accessHash: "secret-access-hash",
          refreshHash: "secret-refresh-hash",
        },
        {
          id: "grant_pending",
          name: "Pending",
          clientId: "client_2",
          redirectUri: "https://example.com/cb",
          createdAt: 710,
          codeHash: "secret-code-hash",
          refreshHash: null,
        },
      ])
      .run();

    const snapshot = exportAccountSnapshot(db, 1_700_000_000_000);
    const serialized = JSON.stringify(snapshot);

    expect(snapshot.exportedAt).toBe(new Date(1_700_000_000_000).toISOString());
    expect(snapshot.profile).toEqual({
      id: "user_1",
      name: "Ada",
      email: "ada@example.com",
      imageUrl: null,
    });
    expect(snapshot.devices).toHaveLength(1);
    expect(snapshot.threads).toEqual([
      {
        machine: "dev_1",
        threadId: "thr_1",
        overview: { title: "Fix legal audit" },
        updatedAt: 300,
        events: [{ seq: 0, text: "hello" }],
        artifacts: [{ kind: "artifact", title: "Chart" }],
        files: [{ kind: "file", path: "README.md" }],
      },
    ]);
    expect(snapshot.readState).toEqual([{ thread: "thr_1", seenAt: 350 }]);
    expect(snapshot.pendingThreadActions).toHaveLength(1);
    expect(snapshot.drafts).toEqual([{ key: "new", draft: { text: "draft" }, updatedAt: 400 }]);
    expect(snapshot.tasks).toEqual([{ id: "task_1", task: { title: "Review" }, updatedAt: 500 }]);
    expect(snapshot.pushSubscriptions).toEqual([
      { device: "dev_1", endpoint: "https://push.example/1", kinds: ["needsYou"], updatedAt: 600 },
    ]);
    expect(snapshot.connectedAssistants).toEqual([
      {
        id: "grant_active",
        name: "Claude",
        clientId: "client_1",
        redirectUri: "https://claude.ai/callback",
        createdAt: 700,
        lastUsedAt: 750,
      },
    ]);
    for (const secret of [
      "super-secret-device-hash",
      "secret-p256dh",
      "secret-auth",
      "secret-access-hash",
      "secret-refresh-hash",
      "secret-code-hash",
    ]) {
      expect(serialized).not.toContain(secret);
    }

    wipeAccountData(db);
    const after = exportAccountSnapshot(db, 1_700_000_000_001);
    expect(after.profile).toBeNull();
    expect(after.devices).toEqual([]);
    expect(after.threads).toEqual([]);
    expect(after.readState).toEqual([]);
    expect(after.pendingThreadActions).toEqual([]);
    expect(after.drafts).toEqual([]);
    expect(after.tasks).toEqual([]);
    expect(after.pushSubscriptions).toEqual([]);
    expect(after.connectedAssistants).toEqual([]);
    expect(db.select().from(tables.stateChunks).all()).toEqual([]);
    expect(db.select().from(tables.assistants).all()).toEqual([]);
  });
});
