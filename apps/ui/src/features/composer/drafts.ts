import {
  AccessMode,
  Attachment,
  MAX_THREAD_TITLE,
  Mention,
  ReasoningEffort,
  StoredSpeed,
  WorkspaceChoice,
} from "@cerium/protocol";
import { Option, Schema } from "effect";
import { Atom } from "effect/reactivity";

import { remember, storageKey, stored } from "../../lib/storage.ts";
import {
  draftText,
  hasContent,
  type Draft,
  type DraftAttachment,
  type DraftComment,
  type DraftStart,
} from "./draft.ts";

// Every draft the window holds, by key: a thread's id, or `new:<uuid>` for a thread not started yet.
// They live in the window's local storage, so nothing that rebuilds the
// message box loses one: reconnecting, a reload, the web client moving to another build, the window
// turning phone-narrow. Files still being prepared, and image previews made in the page, stay in memory
// only; a restored image is read back from its saved file. Signed in, they follow the user to the
// account's other devices too (`draftSync.ts`).

export type Drafts = Readonly<Record<string, Draft>>;

const DRAFTS_KEY = "cerium:drafts";
const NEW_PREFIX = "new:";
const NEW_CHAT_PREFIX = "new:chat:";

/** The key of a thread not started yet, carrying its mode so blank tabs stay distinct in a unified strip. */
export const newDraftKey = (mode: "work" | "chat" = "work"): string =>
  `${mode === "chat" ? NEW_CHAT_PREFIX : NEW_PREFIX}${crypto.randomUUID()}`;

export const isNewDraftKey = (key: string | undefined): key is string => key?.startsWith(NEW_PREFIX) === true;

/** The mode encoded in a draft key (`new:chat:...` is a chat; older `new:...` keys are work). */
export const draftKeyMode = (key: string | undefined): "work" | "chat" =>
  key?.startsWith(NEW_CHAT_PREFIX) === true ? "chat" : "work";

/** The mode of a new-thread draft, preferring its stored start metadata when present. */
export const draftModeOf = (key: string | undefined, startMode?: "work" | "chat"): "work" | "chat" =>
  startMode ?? draftKeyMode(key);

const StoredSegment = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("text"), text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("mention"), mention: Mention }),
]);

const StoredCommentLine = Schema.Struct({
  marker: Schema.Literals(["+", "-", " "]),
  text: Schema.String,
  number: Schema.Finite,
});

const StoredDraft = Schema.Struct({
  segments: Schema.Array(StoredSegment),
  attachments: Schema.Array(Attachment),
  comments: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        quote: Schema.String,
        text: Schema.String,
        // Optional, so the draft a device an older version reads stays a draft it understands.
        element: Schema.optionalKey(
          Schema.Struct({
            tag: Schema.String,
            selector: Schema.String,
            url: Schema.String,
            width: Schema.Finite,
            height: Schema.Finite,
            component: Schema.optionalKey(Schema.String),
            source: Schema.optionalKey(Schema.String),
            styles: Schema.Record(Schema.String, Schema.String),
            html: Schema.String,
            screenshot: Attachment,
          }),
        ),
        file: Schema.optionalKey(
          Schema.Struct({
            path: Schema.String,
            start: Schema.Finite,
            end: Schema.Finite,
            lines: Schema.Array(StoredCommentLine),
          }),
        ),
      }),
    ),
  ),
  start: Schema.optionalKey(
    Schema.Struct({
      mode: Schema.Literals(["work", "chat"]),
      createdAt: Schema.Finite,
      machine: Schema.optionalKey(Schema.String),
      folder: Schema.optionalKey(Schema.String),
      noProject: Schema.optionalKey(Schema.Boolean),
      taskId: Schema.optionalKey(Schema.String),
      model: Schema.optionalKey(Schema.String),
      models: Schema.optionalKey(Schema.Array(Schema.String)),
      effort: Schema.optionalKey(ReasoningEffort),
      autoEffort: Schema.optionalKey(Schema.Boolean),
      speed: Schema.optionalKey(StoredSpeed),
      access: Schema.optionalKey(AccessMode),
      worktree: Schema.optionalKey(Schema.Boolean),
      workspace: Schema.optionalKey(WorkspaceChoice),
    }),
  ),
});
export type StoredDraft = typeof StoredDraft.Type;

export const decodeDraft = Schema.decodeUnknownOption(StoredDraft);

/** What storage keeps of a draft: its text, and the files that are ready to send. */
export const toStored = (draft: Draft): StoredDraft => ({
  segments: draft.segments,
  attachments: draft.attachments.flatMap((attachment) =>
    attachment.state._tag === "Ready" ? [attachment.state.attachment] : [],
  ),
  ...(draft.comments?.length ? { comments: draft.comments } : {}),
  ...(draft.start ? { start: storedStart(draft.start) } : {}),
});

const storedStart = (value: NonNullable<Draft["start"]>): NonNullable<StoredDraft["start"]> => {
  const { workspace, ...start } = value;
  return { ...start, ...(workspace === undefined ? {} : { workspace }) };
};

export const fromStored = (draft: StoredDraft): Draft => ({
  segments: draft.segments,
  attachments: draft.attachments.map((attachment): DraftAttachment => ({
    id: crypto.randomUUID(),
    name: attachment.name,
    mediaType: attachment.mediaType,
    state: { _tag: "Ready", attachment },
  })),
  ...(draft.comments?.length ? { comments: draft.comments } : {}),
  ...(draft.start ? { start: draft.start } : {}),
});

/** What storage keeps of a draft, when it holds anything worth keeping. */
export const keptDraft = (draft: Draft | undefined): StoredDraft | undefined => {
  if (draft === undefined) return undefined;
  const kept = toStored(draft);
  return kept.attachments.length > 0 || kept.comments !== undefined || draftText(kept.segments).trim() !== ""
    ? kept
    : undefined;
};

/** The drafts worth keeping, as storage holds them. */
export const serializeDrafts = (drafts: Drafts): string =>
  JSON.stringify(
    Object.fromEntries(
      Object.entries(drafts).flatMap(([key, draft]) => {
        const kept = keptDraft(draft);
        return kept ? [[key, kept]] : [];
      }),
    ),
  );

// Stamps: when each draft last changed in this window's storage, and a fingerprint of what it held
// then (empty once it's gone), so the account's devices can tell whose edit is the latest.

const STAMPS_KEY = "cerium:draft-stamps";

export interface DraftStamp {
  readonly at: number;
  readonly hash: string;
}
export type DraftStamps = Readonly<Record<string, DraftStamp>>;

const decodeStamps = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Record(Schema.String, Schema.Struct({ at: Schema.Finite, hash: Schema.String })),
  ),
);

/** How long a gone draft's stamp is kept, against a device that was offline bringing it back. */
const GONE_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
const SAVE_DEBOUNCE_MS = 250;

let stampsCache:
  | { readonly key: string | undefined; readonly raw: string | undefined; readonly value: DraftStamps }
  | undefined;
let pendingSave:
  | {
      readonly storage: Storage | undefined;
      readonly draftsKey: string | undefined;
      readonly stampsKey: string | undefined;
      readonly drafts: Drafts;
      stamps?: DraftStamps;
    }
  | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

const currentStorage = (): Storage | undefined =>
  typeof localStorage === "undefined" ? undefined : localStorage;

const flushDraftsSave = () => {
  if (saveTimer !== undefined) {
    clearTimeout(saveTimer);
    saveTimer = undefined;
  }
  const pending = pendingSave;
  if (pending === undefined) return;
  pendingSave = undefined;
  if (
    pending.storage === undefined ||
    currentStorage() !== pending.storage ||
    storageKey(DRAFTS_KEY) !== pending.draftsKey
  ) {
    return;
  }
  if (pending.stamps !== undefined) writeStamps(pending.stamps);
  remember(DRAFTS_KEY, serializeDrafts(pending.drafts));
};

const scheduleDraftsSave = (drafts: Drafts, stamps: DraftStamps | undefined, immediate: boolean) => {
  const storage = currentStorage();
  const draftsKey = storageKey(DRAFTS_KEY);
  const stampsKey = storageKey(STAMPS_KEY);
  const sameScope =
    pendingSave !== undefined && pendingSave.storage === storage && pendingSave.draftsKey === draftsKey;
  const nextStamps = stamps ?? (sameScope ? pendingSave?.stamps : undefined);
  pendingSave = {
    storage,
    draftsKey,
    stampsKey,
    drafts,
    ...(nextStamps === undefined ? {} : { stamps: nextStamps }),
  };
  if (immediate) {
    flushDraftsSave();
    return;
  }
  if (saveTimer !== undefined) clearTimeout(saveTimer);
  saveTimer = setTimeout(flushDraftsSave, SAVE_DEBOUNCE_MS);
};

export const readStamps = (): DraftStamps => {
  const key = storageKey(STAMPS_KEY);
  if (
    pendingSave?.stamps !== undefined &&
    pendingSave.storage === currentStorage() &&
    pendingSave.stampsKey === key
  ) {
    return pendingSave.stamps;
  }
  const raw = stored(STAMPS_KEY);
  if (stampsCache !== undefined && stampsCache.key === key && stampsCache.raw === raw) {
    return stampsCache.value;
  }
  const value = Option.getOrElse(decodeStamps(raw ?? ""), () => ({}));
  stampsCache = { key, raw, value };
  return value;
};

export const writeStamps = (stamps: DraftStamps) => {
  const key = storageKey(STAMPS_KEY);
  if (
    pendingSave !== undefined &&
    pendingSave.storage === currentStorage() &&
    pendingSave.stampsKey === key
  ) {
    delete pendingSave.stamps;
  }
  const raw = JSON.stringify(stamps);
  remember(STAMPS_KEY, raw);
  stampsCache = { key, raw, value: stamps };
};

/** A short fingerprint of what a draft keeps, `""` when it keeps nothing. */
export const fingerprint = (kept: StoredDraft | undefined): string => {
  if (kept === undefined) return "";
  const text = JSON.stringify(kept);
  // FNV-1a over the UTF-16 units, with the length: enough to tell one edit from the next.
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${text.length.toString(36)}.${(hash >>> 0).toString(36)}`;
};

/** `stamps` after `previous` became `next` at `now`: each draft whose content changed is stamped. */
export const stampChanges = (
  previous: Drafts,
  next: Drafts,
  stamps: DraftStamps,
  now: number,
): DraftStamps => {
  const changed: Record<string, DraftStamp> = {};
  for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
    if (previous[key] === next[key]) continue;
    const hash = fingerprint(keptDraft(next[key]));
    if ((stamps[key]?.hash ?? "") !== hash) changed[key] = { at: now, hash };
  }
  const gone = Object.entries(stamps).filter(
    ([, stamp]) => stamp.hash === "" && stamp.at < now - GONE_KEPT_MS,
  );
  if (Object.keys(changed).length === 0 && gone.length === 0) return stamps;
  const kept = { ...stamps, ...changed };
  for (const [key] of gone) if (!(key in changed)) delete kept[key];
  return kept;
};

/** The drafts storage holds; one that no longer reads is dropped without losing the others. */
export const parseDrafts = (text: string | undefined): Drafts => {
  if (text === undefined) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  return Object.fromEntries(
    Object.entries(parsed).flatMap(([key, value]) =>
      Option.match(decodeDraft(value), {
        onNone: () => [],
        onSome: (draft) => [[key, fromStored(draft)]],
      }),
    ),
  );
};

/**
 * `incoming` (another tab's drafts) with this window's own copy of each draft that didn't change
 * there, so files it is still preparing and its image previews survive.
 */
export const mergeDrafts = (current: Drafts, incoming: Drafts): Drafts =>
  Object.fromEntries(
    Object.entries(incoming).map(([key, draft]) => {
      const own = current[key];
      return [key, own && JSON.stringify(toStored(own)) === JSON.stringify(toStored(draft)) ? own : draft];
    }),
  );

/** The window's drafts, kept in local storage and in step with its other tabs. */
export const draftsAtom: Atom.Writable<Drafts> = Atom.writable(
  (get): Drafts => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === storageKey(STAMPS_KEY)) {
        stampsCache = undefined;
        return;
      }
      if (event.key !== storageKey(DRAFTS_KEY)) return;
      pendingSave = undefined;
      if (saveTimer !== undefined) {
        clearTimeout(saveTimer);
        saveTimer = undefined;
      }
      const current = Option.getOrElse(get.self<Drafts>(), () => ({}));
      const merged = mergeDrafts(current, parseDrafts(event.newValue ?? undefined));
      revokeLostPreviews(current, merged);
      get.setSelf(merged);
    };
    const onHide = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") flushDraftsSave();
    };
    const win = typeof window === "undefined" ? undefined : window;
    const doc = typeof document === "undefined" ? undefined : document;
    win?.addEventListener("storage", onStorage);
    win?.addEventListener("pagehide", flushDraftsSave);
    win?.addEventListener("beforeunload", flushDraftsSave);
    doc?.addEventListener("visibilitychange", onHide);
    get.addFinalizer(() => {
      flushDraftsSave();
      win?.removeEventListener("storage", onStorage);
      win?.removeEventListener("pagehide", flushDraftsSave);
      win?.removeEventListener("beforeunload", flushDraftsSave);
      doc?.removeEventListener("visibilitychange", onHide);
    });
    return parseDrafts(stored(DRAFTS_KEY));
  },
  (context, drafts: Drafts) => {
    const previous = context.get(draftsAtom);
    const stamps = readStamps();
    const stamped = stampChanges(previous, drafts, stamps, Date.now());
    context.setSelf(drafts);
    // Persist structural deletions/clears immediately; debounce rapid typing to keep keystrokes off storage I/O.
    const immediate = Object.keys(drafts).length < Object.keys(previous).length;
    scheduleDraftsSave(drafts, stamped !== stamps ? stamped : undefined, immediate);
  },
).pipe(Atom.keepAlive);

/** How a thread not started yet starts, from the moment the user first writes or picks in it. */
export const startedNow = (start: Omit<DraftStart, "createdAt">): DraftStart => ({
  ...start,
  createdAt: Date.now(),
});

/**
 * Updates which machine a new-thread draft runs on, clearing folder and checkout picks from the
 * previous machine while keeping the user's text, attachments, comments, and model choices.
 */
export const withDraftMachine = (
  draft: Draft | undefined,
  mode: "work" | "chat",
  machine: string | undefined,
): Draft => {
  const current = draft ?? { segments: [], attachments: [] };
  const base = current.start ?? startedNow({ mode });
  const {
    machine: _machine,
    folder: _folder,
    noProject: _noProject,
    worktree: _worktree,
    workspace: _workspace,
    ...rest
  } = base;
  return {
    ...current,
    start: machine === undefined ? rest : { ...rest, machine },
  };
};

/** `drafts` with `key`'s draft changed; an emptied one that isn't a new thread's is dropped. */
export const withDraft = (drafts: Drafts, key: string, update: (draft: Draft) => Draft): Drafts => {
  const next = update(drafts[key] ?? { segments: [], attachments: [] });
  return next.start === undefined && !hasContent(next)
    ? withoutDraft(drafts, key)
    : { ...drafts, [key]: next };
};

/**
 * Lets go of the image previews of `before`'s drafts that `after` no longer holds. A draft dropped or
 * replaced without a send never gets them back; one the send is still delivering does, if the send
 * fails, so a plain write to the drafts doesn't call this.
 */
export const revokeLostPreviews = (before: Drafts, after: Drafts) => {
  for (const [key, draft] of Object.entries(before)) {
    if (after[key] === draft) continue;
    const held = new Set(after[key]?.attachments.flatMap((each) => (each.preview ? [each.preview] : [])));
    for (const { preview } of draft.attachments) {
      if (preview && !held.has(preview)) URL.revokeObjectURL(preview);
    }
  }
};

/** `drafts` without `key`'s. */
export const withoutDraft = (drafts: Drafts, key: string): Drafts => {
  if (!(key in drafts)) return drafts;
  const rest = { ...drafts };
  delete rest[key];
  return rest;
};

/** A thread not started yet, as the sidebar lists it. */
export interface NewThreadDraft {
  readonly key: string;
  readonly mode: DraftStart["mode"];
  readonly createdAt: number;
  readonly machine?: string;
  readonly folder?: string;
  /** What the thread would be called if it started now. */
  readonly title: string;
  /** The draft has only files so far. */
  readonly untitled: boolean;
  readonly attachments: number;
}

/** What a new thread is called: the first line of its message, or its first file's name. */
const draftTitle = (draft: Draft): string =>
  (draftText(draft.segments).trim().split("\n")[0]?.trim() || draft.attachments[0]?.name || "").slice(
    0,
    MAX_THREAD_TITLE,
  );

/** The threads not started yet that have something in them, newest first. */
export const newThreadDrafts = (drafts: Drafts): ReadonlyArray<NewThreadDraft> =>
  Object.entries(drafts)
    .flatMap(([key, draft]): ReadonlyArray<NewThreadDraft> => {
      const { start } = draft;
      if (!isNewDraftKey(key) || start === undefined || !hasContent(draft)) return [];
      const title = draftTitle(draft);
      return [
        {
          key,
          mode: start.mode,
          createdAt: start.createdAt,
          ...(start.machine === undefined ? {} : { machine: start.machine }),
          ...(start.folder === undefined ? {} : { folder: start.folder }),
          title: title || "Untitled draft",
          untitled: draftText(draft.segments).trim() === "",
          attachments: draft.attachments.length,
        },
      ];
    })
    .sort((a, b) => b.createdAt - a.createdAt);

const sameDrafts = (a: ReadonlyArray<NewThreadDraft>, b: ReadonlyArray<NewThreadDraft>) =>
  a.length === b.length && JSON.stringify(a) === JSON.stringify(b);

/** The sidebar's drafts, which change only when one is added, retitled or removed, not on every key. */
export const newThreadDraftsAtom = Atom.make((get) => newThreadDrafts(get(draftsAtom))).pipe(
  Atom.withEquality(sameDrafts),
);

/**
 * The threads not started yet as the window's tabs hold them, without the titles that change with
 * every key typed into a first line: the window renders with these, and the tabs and pane headers that
 * name a draft read its title from `newThreadDraftTitleAtom` themselves.
 */
export const newThreadDraftTabsAtom = Atom.make((get) =>
  get(newThreadDraftsAtom).map(({ key, mode, folder }) =>
    folder === undefined ? { key, mode } : { key, mode, folder },
  ),
).pipe(
  Atom.withEquality<
    ReadonlyArray<{ readonly key: string; readonly mode: DraftStart["mode"]; readonly folder?: string }>
  >((a, b) => JSON.stringify(a) === JSON.stringify(b)),
);

/** What the thread not started yet `key` would be called; undefined for any other key. */
export const newThreadDraftTitleAtom = Atom.family((key: string) =>
  Atom.make((get) => get(newThreadDraftsAtom).find((draft) => draft.key === key)?.title),
);

/** One draft, which changes only when it does: another changes with every key typed into its box. */
export const draftAtom = Atom.family((key: string) => Atom.make((get) => get(draftsAtom)[key]));

/** One draft's comments, which change only when one is added, edited or removed. */
export const draftCommentsAtom = Atom.family((key: string) =>
  Atom.make<ReadonlyArray<DraftComment>>((get) => get(draftsAtom)[key]?.comments ?? []).pipe(
    Atom.withEquality<ReadonlyArray<DraftComment>>((a, b) => JSON.stringify(a) === JSON.stringify(b)),
  ),
);

/** How a draft starts, for the parts of the window that show it without its text. */
export const draftStartAtom = Atom.family((key: string) =>
  Atom.make((get) => get(draftsAtom)[key]?.start).pipe(
    Atom.withEquality<DraftStart | undefined>((a, b) => JSON.stringify(a) === JSON.stringify(b)),
  ),
);
