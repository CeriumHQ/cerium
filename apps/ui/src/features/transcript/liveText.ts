import type { AgentEvent } from "@cerium/protocol";

export const emptyLive: ReadonlyMap<string, AgentEvent> = new Map();

const extractLiveText = (event: AgentEvent | undefined): string | undefined => {
  const payload = event?.payload;
  return payload?._tag === "MessageDelta" || payload?._tag === "ReasoningDelta" ? payload.text : undefined;
};

/**
 * Per-block external store for live streaming text overlays.
 * Notifies only the single block whose streamed text actually changed, so settled
 * blocks, layout(), HistoryWindow, and TranscriptFind do zero work per token chunk.
 */
export class LiveTextStore {
  #live: ReadonlyMap<string, AgentEvent> = emptyLive;
  readonly #byBlock = new Map<string, Set<() => void>>();
  readonly #any = new Set<() => void>();

  current(): ReadonlyMap<string, AgentEvent> {
    return this.#live;
  }

  textOf(blockId: string): string | undefined {
    return extractLiveText(this.#live.get(blockId));
  }

  update(next: ReadonlyMap<string, AgentEvent>): void {
    const prev = this.#live;
    if (prev === next) return;
    if (prev.size === 0 && next.size === 0) {
      this.#live = next;
      return;
    }
    this.#live = next;
    let anyChanged = false;
    for (const [id, event] of next) {
      if (prev.get(id) !== event) {
        anyChanged = true;
        const listeners = this.#byBlock.get(id);
        if (listeners !== undefined) {
          for (const listener of listeners) listener();
        }
      }
    }
    for (const id of prev.keys()) {
      if (!next.has(id)) {
        anyChanged = true;
        const listeners = this.#byBlock.get(id);
        if (listeners !== undefined) {
          for (const listener of listeners) listener();
        }
      }
    }
    if (anyChanged && this.#any.size > 0) {
      for (const listener of this.#any) listener();
    }
  }

  subscribeBlock(blockId: string, listener: () => void): () => void {
    let set = this.#byBlock.get(blockId);
    if (set === undefined) {
      set = new Set();
      this.#byBlock.set(blockId, set);
    }
    set.add(listener);
    return () => {
      const listeners = this.#byBlock.get(blockId);
      if (listeners === undefined) return;
      listeners.delete(listener);
      if (listeners.size === 0) this.#byBlock.delete(blockId);
    };
  }

  subscribeAny(listener: () => void): () => void {
    this.#any.add(listener);
    return () => {
      this.#any.delete(listener);
    };
  }
}

export const emptyLiveStore = new LiveTextStore();
