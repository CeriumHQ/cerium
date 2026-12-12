import type { ThreadOverview } from "@cerium/protocol";
import { sql } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { threads } from "./schema.ts";

/**
 * Stores a machine's overview of a thread; says whether it changed. A desktop sends every overview
 * again each time it reconnects, and one already stored as it is needn't be written or sent on.
 */
export const saveOverview = (
  db: DrizzleSqliteDODatabase,
  machine: string,
  overview: ThreadOverview,
  now: number,
  serializedJson?: string,
): boolean => {
  const latest = { overview: serializedJson ?? JSON.stringify(overview), updatedAt: now };
  return (
    db
      .insert(threads)
      .values({ machine, thread: overview.thread.id, ...latest })
      .onConflictDoUpdate({
        target: [threads.machine, threads.thread],
        set: latest,
        setWhere: sql`${threads.overview} IS NOT excluded.overview`,
      })
      .run().rowsWritten > 0
  );
};

// What was seen of each thread is keyed by thread alone and sent whole to every device that
// connects, so it goes with the last cloud copy of its thread. Each check looks a thread up by
// every device's key (the `CROSS JOIN` keeps SQLite from scanning all of the account's threads).

/** Forgets a removed thread's read state unless another machine still has a thread by that id. */
export const forgetRead = (db: DrizzleSqliteDODatabase, thread: string) =>
  db.run(
    sql`DELETE FROM read_state WHERE thread = ${thread} AND NOT EXISTS (
      SELECT 1 FROM devices CROSS JOIN threads
      WHERE threads.machine = devices.id AND threads.thread = ${thread})`,
  );

/** Before a machine's threads go: forgets what was seen of those no other machine has. */
export const forgetMachineRead = (db: DrizzleSqliteDODatabase, machine: string) =>
  db.run(
    sql`DELETE FROM read_state WHERE thread IN (SELECT thread FROM threads WHERE machine = ${machine})
      AND NOT EXISTS (
        SELECT 1 FROM devices CROSS JOIN threads AS other
        WHERE devices.id != ${machine} AND other.machine = devices.id AND other.thread = read_state.thread)`,
  );
