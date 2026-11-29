import { UiEvent, UiEvents, type AgentEvent } from "@cerium/protocol";
import { Option, Schema } from "effect";

import { storageKey, stored } from "../lib/storage.ts";

// Small suffixes of recently opened conversations. Each is read only under its account, machine
// and thread. The inbox decides which threads are still available to open.
export const HISTORY_KEY = "cerium:thread-history";
const MAX_THREADS = 4;
const MAX_EVENTS = 100;
const MAX_CHARS = 128_000;
const Entries = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ key: Schema.String, events: Schema.String })),
);
const readEntries = Schema.decodeUnknownOption(Entries);
const readEvents = Schema.decodeUnknownOption(Schema.fromJsonString(UiEvents));
const writeEvent = Schema.encodeOption(Schema.fromJsonString(UiEvent));
const entries = () => Option.getOrElse(readEntries(stored(HISTORY_KEY)), () => []);

export const historyKey = (account: string, machine: string, thread: string) =>
  JSON.stringify([account, machine, thread]);

export const readThreadHistory = (key: string) => {
  const entry = entries().find((each) => each.key === key);
  return entry === undefined ? undefined : Option.getOrUndefined(readEvents(entry.events));
};

export const saveThreadHistory = (key: string, history: ReadonlyArray<AgentEvent>) => {
  const owned = storageKey(HISTORY_KEY);
  if (owned === undefined) return;
  const events: Array<string> = [];
  let size = 2;
  for (let i = history.length - 1; i >= Math.max(0, history.length - MAX_EVENTS); i--) {
    const event = Option.getOrUndefined(writeEvent(history[i]!));
    if (event === undefined || size + event.length + 1 > MAX_CHARS) break;
    events.push(event);
    size += event.length + 1;
  }
  const copy = { key, events: `[${events.reverse().join(",")}]` };
  const recent = entries().filter((entry) => entry.key !== key);
  try {
    localStorage.setItem(owned, JSON.stringify([copy, ...recent.slice(0, MAX_THREADS - 1)]));
  } catch {
    // If space is tight, prefer the open thread.
    try {
      localStorage.setItem(owned, JSON.stringify([copy]));
    } catch {
      // Storage can be full or blocked.
    }
  }
};
