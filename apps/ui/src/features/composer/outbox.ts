import { Attachment, Mention } from "@cerium/protocol";
import { Option, Schema } from "effect";
import { Atom, type AtomRegistry } from "effect/reactivity";

import type { ConnectionState } from "../../backend/liveness.ts";
import type { DrivenMachine } from "../../backend/machine.ts";
import { storageKey, stored } from "../../lib/storage.ts";
import { WEB } from "../../backend/target.ts";
import type { OutgoingMessage } from "./composerTypes.ts";
import { draftText, type Draft, type Segment } from "./draft.ts";
import { draftsAtom, withDraft } from "./drafts.ts";

// Messages written to a thread while its machine can't be reached: a phone in a tunnel, a desktop
// asleep, a line coming back. Each waits here, in the window's local storage so a reload keeps it,
// until the machine is back and the thread has a lead, then goes in the order it was written. One
// that fails stops the ones behind it, so the lead never reads them out of order.

export type OutboxStatus = "queued" | "sending" | "failed";

/** The machine a message goes to: another desktop's id, or this computer's own. */
export const LOCAL_MACHINE = "local";

export interface OutboxEntry {
  readonly id: string;
  /** A signed-in account, or null for an unlinked desktop. Older entries have no owner. */
  readonly owner?: string | null;
  readonly machine: string;
  readonly threadId: string;
  /** The message as the box held it, for giving it back to the draft. */
  readonly segments: ReadonlyArray<Segment>;
  readonly text: string;
  readonly attachments: ReadonlyArray<Attachment>;
  readonly mentions: ReadonlyArray<Mention>;
  readonly createdAt: number;
  readonly status: OutboxStatus;
  /** Why it failed, written for the user. */
  readonly error?: string;
}

/** Every waiting message, oldest first. */
export type Outbox = ReadonlyArray<OutboxEntry>;

const OUTBOX_KEY = "cerium:outbox";

/** The machine an entry goes to, from the one the window drives. */
export const outboxMachine = (machine: DrivenMachine | undefined): string => machine?.id ?? LOCAL_MACHINE;

/** One thread's place in the outbox. */
export const outboxKey = (machine: string, threadId: string): string => `${machine}/${threadId}`;

/** Whether a message to a machine in `state` waits here rather than going now. */
export const shouldQueue = (state: ConnectionState): boolean => state !== "connected";

/** Legacy entries stay in their original place. Outside account-scoped storage they require confirmation. */
export const inOwnersQueue = (entry: OutboxEntry, owner: string | null) =>
  entry.owner === owner || entry.owner === undefined;

export const INTERRUPTED = "Interrupted while sending. Check the thread before retrying.";
const NOT_SENT = "Not sent.";

const messageOf = (error: unknown): string =>
  typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
    ? error.message
    : NOT_SENT;

// ---- The outbox as data ---------------------------------------------------------------------

/** `outbox` with a new message for `threadId` at its end, and that message. */
export const enqueue = (
  outbox: Outbox,
  target: { readonly machine: string; readonly threadId: string; readonly owner?: string | null },
  message: OutgoingMessage,
  segments: ReadonlyArray<Segment>,
  now: number = Date.now(),
  id: string = crypto.randomUUID(),
): readonly [Outbox, OutboxEntry] => {
  const entry: OutboxEntry = {
    id,
    ...target,
    segments,
    text: message.text,
    attachments: message.attachments,
    mentions: message.mentions,
    createdAt: now,
    status: "queued",
  };
  return [[...outbox, entry], entry];
};

export const withoutEntry = (outbox: Outbox, id: string): Outbox =>
  outbox.some((entry) => entry.id === id) ? outbox.filter((entry) => entry.id !== id) : outbox;

export const withStatus = (outbox: Outbox, id: string, status: OutboxStatus, error?: string): Outbox =>
  outbox.some((entry) => entry.id === id)
    ? outbox.map((entry) => {
        if (entry.id !== id) return entry;
        const { error: _, ...rest } = entry;
        return error === undefined ? { ...rest, status } : { ...rest, status, error };
      })
    : outbox;

/** One thread's waiting messages, oldest first. */
export const entriesFor = (outbox: Outbox, machine: string, threadId: string): Outbox =>
  outbox.filter((entry) => entry.machine === machine && entry.threadId === threadId);

/**
 * The thread's message to send next: its oldest, while it waits. One sending or failed holds the
 * rest back.
 */
export const nextToSend = (outbox: Outbox, machine: string, threadId: string): OutboxEntry | undefined => {
  const head = outbox.find((entry) => entry.machine === machine && entry.threadId === threadId);
  return head?.status === "queued" ? head : undefined;
};

/** What an entry sends. */
export const entryMessage = (entry: OutboxEntry): OutgoingMessage => ({
  text: entry.text,
  attachments: entry.attachments,
  mentions: entry.mentions,
});

/** `current` with the entry's message given back to it, after whatever the box holds already. */
export const restoredDraft = (current: Draft | undefined, entry: OutboxEntry): Draft => {
  const attachments = entry.attachments.map((attachment) => ({
    id: crypto.randomUUID(),
    name: attachment.name,
    mediaType: attachment.mediaType,
    state: { _tag: "Ready" as const, attachment },
  }));
  const base: Draft = current ?? { segments: [], attachments: [] };
  const separator: ReadonlyArray<Segment> =
    entry.segments.length === 0 ? [] : [{ kind: "text", text: "\n\n" }];
  return {
    ...base,
    segments:
      draftText(base.segments).trim() === ""
        ? entry.segments
        : [...base.segments, ...separator, ...entry.segments],
    attachments: [...base.attachments, ...attachments],
  };
};

// ---- Storage --------------------------------------------------------------------------------

const StoredSegment = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("text"), text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("mention"), mention: Mention }),
]);

const StoredEntry = Schema.Struct({
  id: Schema.String,
  owner: Schema.optionalKey(Schema.NullOr(Schema.String)),
  machine: Schema.String,
  threadId: Schema.String,
  segments: Schema.Array(StoredSegment),
  text: Schema.String,
  attachments: Schema.Array(Attachment),
  mentions: Schema.Array(Mention),
  createdAt: Schema.Finite,
  status: Schema.Literals(["queued", "sending", "failed"]),
  error: Schema.optionalKey(Schema.String),
});

const decodeEntry = Schema.decodeUnknownOption(StoredEntry);

export const serializeOutbox = (outbox: Outbox): string => JSON.stringify(outbox);

/**
 * The outbox storage holds; an entry that no longer reads is dropped without losing the others. One
 * left sending by a window that closed may have arrived, so it waits for the user, not a retry.
 */
export const parseOutbox = (text: string | undefined, recover = true): Outbox => {
  if (text === undefined) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((value): Outbox => {
    const entry = Option.getOrUndefined(decodeEntry(value));
    if (entry === undefined) return [];
    if (!WEB && entry.owner === undefined && entry.status === "queued") {
      return [{ ...entry, status: "failed", error: "Check the destination account before retrying." }];
    }
    return [
      recover && entry.status === "sending" ? { ...entry, status: "failed", error: INTERRUPTED } : entry,
    ];
  });
};

/** The window's outbox, kept in local storage and in step with its other tabs. */
export const outboxAtom: Atom.Writable<Outbox> = Atom.writable(
  (get): Outbox => {
    if (typeof window !== "undefined") {
      const onStorage = (event: StorageEvent) => {
        if (event.key === storageKey(OUTBOX_KEY)) get.setSelf(parseOutbox(stored(OUTBOX_KEY), false));
      };
      window.addEventListener("storage", onStorage);
      get.addFinalizer(() => window.removeEventListener("storage", onStorage));
    }
    return parseOutbox(stored(OUTBOX_KEY));
  },
  (context, outbox: Outbox) => {
    const key = storageKey(OUTBOX_KEY);
    if (key === undefined) throw new Error("The signed-in account changed.");
    localStorage.setItem(key, serializeOutbox(outbox));
    context.setSelf(outbox);
  },
).pipe(Atom.keepAlive);

/** One thread's waiting messages, which change only when they do. */
export const threadOutboxAtom = Atom.family((key: string) =>
  Atom.make((get) =>
    get(outboxAtom).filter((entry) => outboxKey(entry.machine, entry.threadId) === key),
  ).pipe(
    Atom.withEquality<Outbox>(
      (a, b) => a.length === b.length && a.every((entry, index) => entry === b[index]),
    ),
  ),
);

// ---- Actions --------------------------------------------------------------------------------

type Registry = AtomRegistry.AtomRegistry;

/** Serialize short storage edits across tabs. The send lock below can last a network round trip. */
const locked = async <A>(key: string, run: () => A | Promise<A>): Promise<A> => {
  if (!navigator.locks) throw new Error("This browser cannot safely coordinate queued messages across tabs.");
  return navigator.locks.request(key, run);
};

const update = <A>(registry: Registry, change: (outbox: Outbox) => readonly [Outbox, A]): Promise<A> => {
  const key = storageKey(OUTBOX_KEY);
  return locked(`${key}:edit`, () => {
    if (key === undefined || storageKey(OUTBOX_KEY) !== key)
      throw new Error("The signed-in account changed.");
    const current = parseOutbox(stored(OUTBOX_KEY), false);
    const [next, result] = change(current);
    if (next !== current) registry.set(outboxAtom, next);
    return result;
  });
};

export const queueMessage = (
  registry: Registry,
  target: { readonly machine: string; readonly threadId: string; readonly owner: string | null },
  message: OutgoingMessage,
  segments: ReadonlyArray<Segment>,
) => update(registry, (current) => enqueue(current, target, message, segments));

export const cancelMessage = (registry: Registry, id: string) =>
  locked(`${storageKey(OUTBOX_KEY)}:send:${id}`, () =>
    update(registry, (outbox) => [withoutEntry(outbox, id), undefined]),
  );

/** Wait out a live send in another tab before treating a stored "sending" as interrupted. */
export const retryMessage = (registry: Registry, id: string, owner: string | null) =>
  locked(`${storageKey(OUTBOX_KEY)}:send:${id}`, () =>
    update(registry, (outbox) => {
      const entry = outbox.find((each) => each.id === id);
      if (!entry || entry.status === "queued" || (entry.owner !== undefined && entry.owner !== owner))
        return [outbox, undefined];
      return [
        withStatus(outbox, id, "queued").map((each) => (each.id === id ? { ...each, owner } : each)),
        undefined,
      ];
    }),
  );

export const restoreToDraft = (registry: Registry, id: string, draftKey: string) =>
  update(registry, (outbox) => {
    const entry = outbox.find((each) => each.id === id);
    if (entry === undefined || entry.status === "sending") return [outbox, false];
    registry.set(
      draftsAtom,
      withDraft(registry.get(draftsAtom), draftKey, (draft) => restoredDraft(draft, entry)),
    );
    return [withoutEntry(outbox, id), true];
  });

export interface FlushOptions {
  readonly machine: string;
  readonly threadId: string;
  readonly owner: string | null;
  /** False confirms no delivery. A rejection can be a lost acknowledgement. */
  readonly send: (message: OutgoingMessage) => Promise<unknown>;
  /** Checked immediately before claiming and dispatching each message. */
  readonly ready?: () => boolean;
}

/**
 * Sends a thread's waiting messages one by one, oldest first, until none waits or one fails.
 * Resolves how many went. A flush already under way for the thread makes this one do nothing.
 */
export const flushOutbox = async (registry: Registry, options: FlushOptions): Promise<number> => {
  const { machine, threadId, owner, send, ready = () => true } = options;
  const key = storageKey(OUTBOX_KEY);
  const current = () => key !== undefined && storageKey(OUTBOX_KEY) === key && ready();
  const first = (outbox: Outbox) =>
    outbox.find((e) => e.machine === machine && e.threadId === threadId && inOwnersQueue(e, owner));
  let sent = 0;
  while (current()) {
    const head = first(registry.get(outboxAtom));
    if (!head || head.status === "failed") break;
    const delivered = await locked(`${key}:send:${head.id}`, async () => {
      if (!current()) return false;
      const claimed = await update(registry, (outbox) => {
        const next = first(outbox);
        if (next?.id !== head.id || !current()) return [outbox, false];
        // The previous sender's tab closed before it recorded the outcome. It no longer holds this lock.
        if (next.status === "sending") return [withStatus(outbox, head.id, "failed", INTERRUPTED), false];
        return next.status === "queued" ? [withStatus(outbox, head.id, "sending"), true] : [outbox, false];
      });
      if (!claimed) return false;
      let status: OutboxStatus | undefined;
      let error: string | undefined;
      if (!current()) status = "queued";
      else {
        try {
          if ((await send(entryMessage(head))) === false) {
            status = ready() ? "failed" : "queued";
            error = NOT_SENT;
          }
        } catch (cause) {
          // A lost acknowledgement may follow a successful send. Only an explicit retry can repeat it.
          status = "failed";
          error = ready() ? messageOf(cause) : INTERRUPTED;
        }
      }
      if (storageKey(OUTBOX_KEY) === key) {
        await update(registry, (outbox) => [
          status === undefined ? withoutEntry(outbox, head.id) : withStatus(outbox, head.id, status, error),
          undefined,
        ]);
      }
      return status === undefined;
    });
    if (!delivered) break;
    sent++;
  }
  return sent;
};
