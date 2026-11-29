import type { AgentEvent, AgentId, EventId, ThreadId } from "@cerium/protocol";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import { forgetCachedThreads } from "../src/web/cache.ts";
import { historyKey, readThreadHistory, saveThreadHistory } from "../src/web/threadHistory.ts";

describe("the browser's saved conversation", () => {
  it("keeps recent settled events for the same owner, machine and thread, and forgets them at sign-out", () => {
    const items = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
      removeItem: (key: string) => items.delete(key),
    });
    try {
      const key = historyKey("acct", "studio", "thread");
      const events = Array.from({ length: 110 }, (_, sequence): AgentEvent => ({
        id: `event-${sequence}` as EventId,
        sequence,
        threadId: "thread" as ThreadId,
        agentId: "lead" as AgentId,
        at: sequence,
        payload: { _tag: "MessageCompleted", messageId: "message", text: "Ready to review" },
      }));
      saveThreadHistory(key, events);
      expect(readThreadHistory(key)).toEqual(events.slice(-100));
      expect(readThreadHistory(historyKey("other", "studio", "thread"))).toBeUndefined();
      expect(readThreadHistory(historyKey("acct", "other", "thread"))).toBeUndefined();
      expect(readThreadHistory(historyKey("acct", "studio", "other"))).toBeUndefined();
      saveThreadHistory(key, []);
      expect(readThreadHistory(key)).toEqual([]);
      forgetCachedThreads();
      expect(readThreadHistory(key)).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
