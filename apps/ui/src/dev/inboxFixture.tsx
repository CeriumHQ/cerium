import { useState } from "react";

import { paneClass } from "../components/ui/Pane.tsx";
import type { CardDigest } from "../features/threads/digest.ts";
import { InboxCard } from "../features/threads/InboxCard.tsx";
import type { ThreadSummary } from "../features/threads/model.ts";

// The inbox's cards in every state a thread can be in, with what their second line says, for
// building and screenshotting them without agents at work: `?playground&inbox` in the dev server.

const minute = 60_000;

const thread = (id: string, title: string, fields: Partial<ThreadSummary>): ThreadSummary => ({
  id,
  title,
  mode: "work",
  project: "tinyqueue",
  folder: "/work/tinyqueue",
  status: "idle",
  providers: ["claude"],
  unread: false,
  updatedAt: Date.now() - minute,
  ...fields,
});

/** The fixture's sections, each card with its thread and digest. */
export const inboxFixture = (
  now: number,
): ReadonlyArray<{
  readonly label: string;
  readonly cards: ReadonlyArray<{ readonly thread: ThreadSummary; readonly digest?: CardDigest }>;
}> => [
  {
    label: "Needs you",
    cards: [
      {
        thread: thread("push", "Ship the rate limiter", {
          status: "awaitingApproval",
          worktree: { branch: "feat/rate-limit", base: "main" },
          updatedAt: now - 2 * minute,
        }),
        digest: {
          kind: "asks",
          text: "Push feat/rate-limit to origin",
          permission: { agentId: "agt_lead", requestId: "p1" },
        },
      },
      {
        thread: thread("failed", "Migrate the config loader", {
          status: "failed",
          unread: true,
          providers: ["codex"],
          project: "linkpad",
          updatedAt: now - 9 * minute,
        }),
        digest: { kind: "failed", text: "The 5-hour limit ran out mid-turn" },
      },
    ],
  },
  {
    label: "Working",
    cards: [
      {
        thread: thread("refactor", "Refactor retry scheduler", {
          status: "running",
          providers: ["codex", "claude"],
          updatedAt: now,
        }),
        digest: { kind: "working", step: "Wire retries into the scheduler", since: now - 4 * minute },
      },
      {
        thread: thread("notes", "Write the 0.5.0 release notes", {
          status: "running",
          updatedAt: now,
        }),
        digest: { kind: "working", since: now - 12 * minute },
      },
    ],
  },
  {
    label: "Unread",
    cards: [
      {
        thread: thread("abort", "Add AbortSignal cancellation", {
          unread: true,
          worktree: { branch: "feat/abort-signal", base: "main" },
          providers: ["claude", "codex", "opencode"],
          updatedAt: now - 70 * minute,
        }),
        digest: { kind: "finished", added: 112, removed: 2, files: 3, findings: 2 },
      },
    ],
  },
  {
    label: "Today",
    cards: [
      {
        thread: thread("ci", "Fix failing CI on main", {
          worktree: { branch: "cerium/fix-ci", base: "main" },
          updatedAt: now - 180 * minute,
        }),
        digest: { kind: "finished", added: 9, removed: 6, files: 1, ci: "passed" },
      },
    ],
  },
];

/** The fixture's cards as the inbox lays them out, under their sections' labels. */
export function InboxFixture() {
  const [now] = useState(() => Date.now());
  return (
    <div className="flex h-full bg-surface-window p-1.5">
      <nav aria-label="Inbox" className={`w-[300px] overflow-hidden px-2 py-2 ${paneClass}`}>
        <ul>
          {inboxFixture(now).map(({ label, cards }) => (
            <li key={label}>
              <p className="px-2 pt-3 pb-1 text-caption font-medium text-fg-tertiary">{label}</p>
              <ul>
                {cards.map(({ thread, digest }) => (
                  <li key={thread.id}>
                    <InboxCard
                      thread={thread}
                      selected={false}
                      pinned={false}
                      actions={[]}
                      onSelect={() => undefined}
                      onRename={async () => false}
                      {...(digest ? { digest } : {})}
                      onAnswer={() => undefined}
                    />
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
