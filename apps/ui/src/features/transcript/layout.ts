import type { ModelSpeed, ProviderId, ReasoningEffort } from "@cerium/protocol";

import {
  isAnswerNotice,
  isPermissionNotice,
  parsePermissionNotice,
  type RoutedDecision,
  type TranscriptBlock,
} from "./model.ts";
import { isPushCall } from "./push.ts";
import { outputText, type ToolBlock } from "./tools.ts";

// How a thread's blocks become what the transcript shows: inputs, tool calls grouped into runs, and
// the end of each turn with the text it can copy.

type Block<K extends TranscriptBlock["kind"]> = Extract<TranscriptBlock, { kind: K }>;

/** One child permission request handled by the lead in the control plane. */
export interface ChildApprovalEntry {
  readonly id: string;
  readonly role: string;
  readonly toolName: string;
  readonly summary: string;
  readonly requestId?: string;
  readonly decision?: "allow" | "allowForSession" | "deny";
  readonly reason?: string;
}

export type Item =
  | { readonly kind: "input"; readonly id: string; readonly blocks: ReadonlyArray<TranscriptBlock> }
  /**
   * Where the user switched the agent's model, or just its effort or speed, or handed it to another
   * harness.
   */
  | {
      readonly kind: "switch";
      readonly id: string;
      readonly provider?: ProviderId;
      readonly model: string;
      readonly effort?: ReasoningEffort;
      readonly speed?: ModelSpeed;
      readonly change: "model" | "effort" | "speed" | "handoff";
    }
  /** Where the thread came from: a session the user had with the harness outside Cerium. */
  | { readonly kind: "imported"; readonly id: string; readonly block: Block<"imported"> }
  | { readonly kind: "tools"; readonly id: string; readonly tools: ReadonlyArray<Block<"tool">> }
  | { readonly kind: "childResults"; readonly id: string; readonly notices: ReadonlyArray<Block<"notice">> }
  /** Internal child permission handshakes folded out of the user-facing conversation stream. */
  | {
      readonly kind: "childApprovals";
      readonly id: string;
      readonly entries: ReadonlyArray<ChildApprovalEntry>;
    }
  | { readonly kind: "spawns"; readonly id: string; readonly spawns: ReadonlyArray<Block<"spawn">> }
  /** A request to start an agent that waits for the user's approval, which leaves no card yet. */
  | { readonly kind: "spawnAsk"; readonly id: string; readonly call: Block<"tool"> }
  /** A push through Cerium's `push` tool, shown with its checks rather than as a row of a run. */
  | { readonly kind: "push"; readonly id: string; readonly call: Block<"tool"> }
  | { readonly kind: "block"; readonly id: string; readonly block: TranscriptBlock }
  /**
   * The end of a turn, with the response's text for its copy button and, for an agent on Auto, what
   * the effort router decided for the turn.
   */
  | {
      readonly kind: "turnEnd";
      readonly id: string;
      readonly block: Block<"turnEnd">;
      readonly text: string;
      readonly routed?: RoutedDecision;
    }
  | { readonly kind: "run"; readonly id: string; readonly steps: ReadonlyArray<Item> }
  /**
   * The agent's work on a response before its final message: its runs of calls, its thoughts and
   * what it said along the way. `done` once the response is over (its turn ended, or the user or
   * another agent spoke), so the agent is no longer on it. A message after the work doesn't end it:
   * most calls follow a line about what the agent is doing next, and the work would fold and open
   * again around each one.
   */
  | {
      readonly kind: "work";
      readonly id: string;
      readonly steps: ReadonlyArray<Item>;
      readonly done: boolean;
    }
  /** The turns a rewind replaced, laid out like the conversation, with how many of the user's messages began them. */
  | {
      readonly kind: "replaced";
      readonly id: string;
      readonly items: ReadonlyArray<Item>;
      readonly turns: number;
      /** The files a restore put back as they were before these turns. */
      readonly files?: number;
    };

/** Arrays belong to this invocation until the finished layout is returned read-only. */
type BuildingItem =
  | Exclude<Item, { kind: "input" | "tools" | "spawns" | "childResults" | "childApprovals" }>
  | { kind: "input"; id: string; blocks: Array<TranscriptBlock> }
  | { kind: "tools"; id: string; tools: Array<Block<"tool">> }
  | { kind: "childResults"; id: string; notices: Array<Block<"notice">> }
  | { kind: "childApprovals"; id: string; entries: Array<ChildApprovalEntry> }
  | { kind: "spawns"; id: string; spawns: Array<Block<"spawn">> };

// Every update asks these of every call; most are a harness's own tools, which the prefix rules out
// before the pattern runs.
const isSpawnCall = (block: TranscriptBlock): block is ToolBlock =>
  block.kind === "tool" &&
  block.toolName.startsWith("mcp__") &&
  /^mcp__[^_]+__spawn_agent$/.test(block.toolName);

const isAskCall = (block: TranscriptBlock): block is ToolBlock =>
  block.kind === "tool" &&
  block.toolName.startsWith("mcp__") &&
  /^mcp__[^_]+__ask_user$/.test(block.toolName);

const isAnswerPermissionCall = (block: TranscriptBlock): block is ToolBlock =>
  block.kind === "tool" &&
  block.toolName.startsWith("mcp__") &&
  /^mcp__[^_]+__answer_permission$/.test(block.toolName);

const answerPermissionDecision = (
  call: ToolBlock,
): {
  readonly requestId?: string;
  readonly decision?: "allow" | "allowForSession" | "deny";
  readonly reason?: string;
} => {
  const input =
    typeof call.input === "object" && call.input !== null ? (call.input as Record<string, unknown>) : {};
  const requestId = typeof input["requestId"] === "string" ? input["requestId"] : undefined;
  const raw = input["decision"];
  const decision = raw === "allow" || raw === "allowForSession" || raw === "deny" ? raw : undefined;
  const reason =
    typeof input["reason"] === "string" && input["reason"].trim() ? input["reason"].trim() : undefined;
  return {
    ...(requestId === undefined ? {} : { requestId }),
    ...(decision === undefined ? {} : { decision }),
    ...(reason === undefined ? {} : { reason }),
  };
};

/** How a spawn call turned out, from its result: the agent started, or the user must approve it first. */
const spawnResult = (call: ToolBlock): "spawned" | "pendingApproval" | undefined => {
  try {
    const status: unknown = (JSON.parse(outputText(call.output)) as { status?: unknown }).status;
    return status === "spawned" || status === "pendingApproval" ? status : undefined;
  } catch {
    return undefined;
  }
};

/**
 * A permission request shares its id with the tool call it gates. While pending, the approval card
 * stands in for the call's row; once decided, the row alone tells the story.
 *
 * Cerium's own spawn calls are shown by the agent cards they create. That leaves out the ones that
 * create none: a refused call keeps its row, which says why, and a request waiting for approval gets
 * a line of its own. Likewise a question shows as its card, and only a refused `ask_user` call as a row.
 */
const visible = (blocks: ReadonlyArray<TranscriptBlock>): ReadonlyArray<TranscriptBlock> => {
  // Requests by the block id of the call each gates, so a long thread's thousands of calls are looked
  // up by their own ids rather than each renamed to compare.
  const pending = new Set<string>();
  const decided = new Map<string, string>();
  for (const block of blocks) {
    if (block.kind !== "permission") continue;
    const call = block.id.replace(/^permission:/, "tool:");
    if (block.resolution === undefined) pending.add(call);
    else decided.set(call, block.id);
  }
  /** The decided requests whose call has a row. */
  const told = new Set<string>();
  if (decided.size > 0) {
    for (const block of blocks) {
      const request = block.kind === "tool" ? decided.get(block.id) : undefined;
      if (request !== undefined) told.add(request);
    }
  }
  return blocks.filter((block) => {
    if (isSpawnCall(block) && block.status !== "error" && spawnResult(block) !== "pendingApproval") {
      return false;
    }
    if (isAskCall(block) && block.status !== "error") return false;
    if (block.kind === "tool") return !pending.has(block.id);
    if (block.kind === "permission") return block.resolution === undefined || !told.has(block.id);
    return true;
  });
};

/** Turns blocks into display items: user inputs, and grouped tools and spawns. */
export const layout = (blocks: ReadonlyArray<TranscriptBlock>): ReadonlyArray<Item> => {
  const items: Array<BuildingItem> = [];
  // The harness the agent runs on, for a switch to another model.
  let provider: ProviderId | undefined;
  // The router decides before the turn starts, and its word waits for the turn's footer.
  let routed: RoutedDecision | undefined;
  // Collect decisions from `answer_permission` calls so permission notices carry their outcome
  // and internal approval-only turns can fold cleanly out of the main conversation stream.
  const permissionDecisions = new Map<
    string,
    { readonly decision?: "allow" | "allowForSession" | "deny"; readonly reason?: string }
  >();
  for (const block of blocks) {
    if (!isAnswerPermissionCall(block) || block.status === "error") continue;
    const parsed = answerPermissionDecision(block);
    if (parsed.requestId !== undefined) {
      permissionDecisions.set(parsed.requestId, {
        ...(parsed.decision === undefined ? {} : { decision: parsed.decision }),
        ...(parsed.reason === undefined ? {} : { reason: parsed.reason }),
      });
    }
  }

  const visibleBlocks = visible(blocks);
  /**
   * True when the blocks from `start` through the next `turnEnd` (or end of list) are purely
   * internal child-permission handshakes (permission notices, optional reasoning, `answer_permission`
   * calls, and an optional `turnEnd` with no user-facing message or other work).
   */
  const permissionOnlyTurnEnd = (start: number): number | undefined => {
    let sawPermission = false;
    let index = start;
    while (index < visibleBlocks.length) {
      const current = visibleBlocks[index]!;
      if (isPermissionNotice(current)) {
        sawPermission = true;
        index++;
        continue;
      }
      if (current.kind === "routed") {
        index++;
        continue;
      }
      if (
        sawPermission &&
        (current.kind === "reasoning" || (isAnswerPermissionCall(current) && current.status !== "error"))
      ) {
        index++;
        continue;
      }
      if (sawPermission && current.kind === "turnEnd") {
        return index;
      }
      return undefined;
    }
    return sawPermission ? visibleBlocks.length - 1 : undefined;
  };

  const pushApproval = (block: Block<"notice">) => {
    const parsed = parsePermissionNotice(block.item.text);
    const outcome = parsed.requestId ? permissionDecisions.get(parsed.requestId) : undefined;
    const entry: ChildApprovalEntry = {
      id: block.id,
      role: parsed.role,
      toolName: parsed.toolName,
      summary: parsed.summary,
      ...(parsed.requestId === undefined ? {} : { requestId: parsed.requestId }),
      ...(outcome?.decision === undefined ? {} : { decision: outcome.decision }),
      ...(outcome?.reason === undefined ? {} : { reason: outcome.reason }),
    };
    const previous = items.at(-1);
    if (previous?.kind === "childApprovals") previous.entries.push(entry);
    else items.push({ kind: "childApprovals", id: `childApprovals:${block.id}`, entries: [entry] });
  };

  for (let index = 0; index < visibleBlocks.length; index++) {
    const block = visibleBlocks[index]!;
    const last = items.at(-1);
    if (block.kind === "notice" && isPermissionNotice(block)) {
      const end = permissionOnlyTurnEnd(index);
      if (end !== undefined) {
        for (let cursor = index; cursor <= end; cursor++) {
          const item = visibleBlocks[cursor]!;
          if (item.kind === "notice" && isPermissionNotice(item)) pushApproval(item);
        }
        routed = undefined;
        index = end;
        continue;
      }
      pushApproval(block);
      continue;
    }
    if (isAnswerPermissionCall(block) && block.status !== "error") {
      // Already represented on the folded childApprovals entry above.
      continue;
    }
    if (block.kind === "routed") {
      routed = block.decision;
      continue;
    }
    if (block.kind === "model") {
      provider = block.provider ?? provider;
      if (block.change !== "start") {
        items.push({
          kind: "switch",
          id: block.id,
          ...(provider ? { provider } : {}),
          model: block.model,
          ...(block.effort ? { effort: block.effort } : {}),
          ...(block.speed ? { speed: block.speed } : {}),
          change: block.change,
        });
      }
      continue;
    }
    if (block.kind === "imported") {
      items.push({ kind: "imported", id: block.id, block });
      continue;
    }
    if (block.kind === "replaced") {
      routed = undefined;
      items.push({
        kind: "replaced",
        id: block.id,
        items: layout(block.blocks),
        turns: block.blocks.filter((each) => each.kind === "user").length,
        ...(block.files === undefined ? {} : { files: block.files }),
      });
      continue;
    }
    if (block.kind === "user") {
      if (last?.kind === "input") last.blocks.push(block);
      else items.push({ kind: "input", id: block.id, blocks: [block] });
      continue;
    }
    // The user's answer to a question shows on the question; what the agent does with it is a new
    // response, as after a message.
    if (isAnswerNotice(block)) continue;
    const previous = items.at(-1);
    if (isSpawnCall(block) && block.status !== "error") {
      items.push({ kind: "spawnAsk", id: block.id, call: block });
    } else if (block.kind === "tool" && block.status !== "error" && isPushCall(block)) {
      items.push({ kind: "push", id: block.id, call: block });
    } else if (block.kind === "tool") {
      if (previous?.kind === "tools") previous.tools.push(block);
      else items.push({ kind: "tools", id: block.id, tools: [block] });
    } else if (block.kind === "notice" && block.item._tag === "ChildFinishedTurn") {
      if (previous?.kind === "childResults") previous.notices.push(block);
      else items.push({ kind: "childResults", id: `childResults:${block.id}`, notices: [block] });
    } else if (block.kind === "spawn") {
      if (previous?.kind === "spawns") previous.spawns.push(block);
      else items.push({ kind: "spawns", id: block.id, spawns: [block] });
    } else if (block.kind === "turnEnd") {
      items.push({
        kind: "turnEnd",
        id: block.id,
        block,
        // The final message's, which gathering the response's work finds.
        text: "",
        ...(routed?.effort === undefined ? {} : { routed }),
      });
      routed = undefined;
    } else {
      items.push({ kind: "block", id: block.id, block });
    }
  }
  return gather(fold(items));
};

const isStep = (item: Item) =>
  item.kind === "tools" || (item.kind === "block" && item.block.kind === "reasoning");

/** When each of a run's steps began and ended: its calls' and its thoughts'. */
export const runTimings = (steps: ReadonlyArray<Item>) =>
  steps.flatMap<{ readonly startedAt?: number; readonly endedAt?: number }>((step) =>
    step.kind === "tools"
      ? step.tools
      : step.kind === "block" && step.block.kind === "reasoning"
        ? [step.block]
        : [],
  );

/** Folds each stretch of tool calls, and the reasoning between them, into one run. */
const fold = (items: ReadonlyArray<Item>): ReadonlyArray<Item> => {
  const folded: Array<Item> = [];
  let steps: Array<Item> = [];
  const flush = () => {
    // Reasoning alone is already one line.
    if (steps.some((step) => step.kind === "tools"))
      folded.push({ kind: "run", id: `run:${steps[0]!.id}`, steps });
    else folded.push(...steps);
    steps = [];
  };
  for (const item of items) {
    if (isStep(item)) {
      steps.push(item);
    } else {
      flush();
      folded.push(item);
    }
  }
  flush();
  return folded;
};

/** Where one response ends and the next begins: what the agent was given, and the turn's end. */
const isBoundary = (item: Item) =>
  item.kind === "input" ||
  item.kind === "switch" ||
  item.kind === "imported" ||
  item.kind === "replaced" ||
  item.kind === "turnEnd" ||
  item.kind === "childResults" ||
  item.kind === "childApprovals" ||
  // What the agent does with the user's answer is a new response, as after a message.
  (item.kind === "block" && (item.block.kind === "notice" || item.block.kind === "question"));

/**
 * What a response shows whatever became of the work around it: what the user must answer, the
 * agents and pushes it started, and what went wrong with the turn itself.
 */
const isOutcome = (item: Item) =>
  item.kind === "spawns" ||
  item.kind === "spawnAsk" ||
  item.kind === "push" ||
  (item.kind === "block" &&
    (item.block.kind === "error" ||
      item.block.kind === "limit" ||
      item.block.kind === "compacted" ||
      (item.block.kind === "permission" && item.block.resolution === undefined)));

const messageText = (item: Item) =>
  item.kind === "block" && item.block.kind === "message" ? item.block.text : undefined;

/**
 * Gathers each response's work under one item ahead of its final message, which is whatever the
 * agent said after its last call or thought. A message the agent is still writing counts as final
 * until another call follows it; then it joins the work. A turn's end copies the final message.
 */
const gather = (items: ReadonlyArray<Item>): ReadonlyArray<Item> => {
  const gathered: Array<Item> = [];
  let segment: Array<Item> = [];
  const flush = (next: Item | undefined) => {
    const last = segment.findLastIndex((item) => messageText(item) === undefined && !isOutcome(item));
    const steps = segment.filter((item, index) => index <= last && !isOutcome(item));
    const rest = segment.filter((item, index) => index > last || isOutcome(item));
    const final = rest.flatMap((item) => messageText(item) ?? []);
    if (steps.length > 0) {
      gathered.push({
        kind: "work",
        id: `work:${steps[0]!.id}`,
        steps,
        done: next !== undefined,
      });
    }
    gathered.push(...rest);
    if (next?.kind === "turnEnd") {
      gathered.push({ ...next, text: final.join("\n\n") });
    } else if (next !== undefined) {
      gathered.push(next);
    }
    segment = [];
  };
  for (const item of items) {
    if (isBoundary(item)) flush(item);
    else segment.push(item);
  }
  flush(undefined);
  return gathered;
};

/** Whether the end of the transcript already shows the agent at work, or waiting on the user. */
export const showsProgress = (item: Item | undefined): boolean => {
  switch (item?.kind) {
    // Work the agent is still on says so in its header.
    case "work":
      return !item.done;
    case "run":
      return showsProgress(item.steps.at(-1));
    case "tools":
      return item.tools.some((tool) => tool.status === "running");
    case "push":
      return item.call.status === "running";
    case "block":
      return (
        ((item.block.kind === "message" || item.block.kind === "reasoning") && item.block.streaming) ||
        ((item.block.kind === "permission" || item.block.kind === "question") &&
          item.block.resolution === undefined)
      );
    default:
      return false;
  }
};
