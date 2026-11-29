/// <reference types="node" />

import { describe, expect, it } from "@effect/vitest";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import type { ThreadOverview } from "@cerium/protocol";

import { forgetMachineRead, forgetRead, saveOverview } from "../src/threadRows.ts";

const migrations = join(import.meta.dirname, "..", "migrations");

const account = () => {
  const sqlite = new DatabaseSync(":memory:");
  for (const folder of readdirSync(migrations)
    .filter((name) => /^\d/.test(name))
    .sort())
    sqlite.exec(readFileSync(join(migrations, folder, "migration.sql"), "utf8"));
  const statements: Array<{ sql: string; bindings: ReadonlyArray<SQLInputValue> }> = [];
  const db = drizzle({
    sql: {
      exec: (sql: string, ...bindings: ReadonlyArray<SQLInputValue>) => {
        statements.push({ sql, bindings });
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
  const device = (id: string) =>
    sqlite
      .prepare(
        `INSERT INTO devices (id, kind, name, platform, channel, version, secret_hash, created_at)
         VALUES (?, 'desktop', ?, 'darwin', 'stable', '1', 'x', 0)`,
      )
      .run(id, id);
  const thread = (machine: string, id: string) =>
    sqlite
      .prepare("INSERT INTO threads (machine, thread, overview, updated_at) VALUES (?, ?, '{}', 0)")
      .run(machine, id);
  const seen = (id: string) =>
    sqlite.prepare("INSERT INTO read_state (thread, seen_at) VALUES (?, 1)").run(id);
  const read = () =>
    sqlite
      .prepare("SELECT thread FROM read_state ORDER BY thread")
      .all()
      .map((row) => row.thread);
  const plan = (index: number) => {
    const { sql, bindings } = statements[index]!;
    return sqlite
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...bindings)
      .map((row) => String(row.detail));
  };
  const unthread = (machine: string, id?: string) =>
    sqlite
      .prepare(`DELETE FROM threads WHERE machine = ?${id === undefined ? "" : " AND thread = ?"}`)
      .run(...(id === undefined ? [machine] : [machine, id]));
  const stored = () =>
    sqlite
      .prepare("SELECT thread, overview, updated_at AS updatedAt FROM threads ORDER BY thread")
      .all()
      .map((row) => ({ ...row }));
  return { db, device, thread, seen, read, plan, unthread, statements, stored };
};

describe("read state of removed threads", () => {
  it("goes with a thread's last cloud copy, and is kept while another machine has it", () => {
    const a = account();
    a.device("laptop");
    a.device("desk");
    a.thread("laptop", "one");
    a.thread("laptop", "shared");
    a.thread("desk", "shared");
    for (const id of ["one", "shared", "local-only"]) a.seen(id);

    a.unthread("laptop", "one");
    forgetRead(a.db, "one");
    a.unthread("laptop", "shared");
    forgetRead(a.db, "shared");
    expect(a.read()).toEqual(["local-only", "shared"]);

    a.unthread("desk", "shared");
    forgetRead(a.db, "shared");
    expect(a.read()).toEqual(["local-only"]);
  });

  it("goes with a removed machine's threads that no other machine has", () => {
    const a = account();
    a.device("laptop");
    a.device("desk");
    a.thread("laptop", "mine");
    a.thread("laptop", "shared");
    a.thread("desk", "shared");
    a.thread("desk", "theirs");
    for (const id of ["mine", "shared", "theirs", "local-only"]) a.seen(id);

    forgetMachineRead(a.db, "laptop");
    expect(a.read()).toEqual(["local-only", "shared", "theirs"]);
  });

  it("looks threads up by key instead of scanning every thread of the account", () => {
    const a = account();
    forgetRead(a.db, "one");
    forgetMachineRead(a.db, "laptop");
    for (const index of [0, 1])
      expect(a.plan(index).filter((step) => /SCAN (threads|other)/.test(step))).toEqual([]);
  });
});

const overview = (id: string, title: string) =>
  ({ thread: { id, title, createdAt: 0 }, agents: [] }) as unknown as ThreadOverview;

describe("a machine's overviews", () => {
  it("are written and passed on only when they change", () => {
    const a = account();
    expect(saveOverview(a.db, "laptop", overview("one", "First"), 1)).toBe(true);
    expect(saveOverview(a.db, "laptop", overview("two", "Second"), 1)).toBe(true);
    // A reconnecting desktop sends both again, one of them renamed meanwhile.
    expect(saveOverview(a.db, "laptop", overview("one", "First"), 2)).toBe(false);
    expect(saveOverview(a.db, "laptop", overview("two", "Renamed"), 2)).toBe(true);
    // Another machine's thread by the same id is its own.
    expect(saveOverview(a.db, "desk", overview("one", "First"), 3)).toBe(true);
    expect(a.stored()).toEqual([
      { thread: "one", overview: JSON.stringify(overview("one", "First")), updatedAt: 1 },
      { thread: "one", overview: JSON.stringify(overview("one", "First")), updatedAt: 3 },
      { thread: "two", overview: JSON.stringify(overview("two", "Renamed")), updatedAt: 2 },
    ]);
  });
});
