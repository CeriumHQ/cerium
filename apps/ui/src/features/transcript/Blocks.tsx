import { AgentRoleLabel } from "../teams/TeamParts.tsx";
import { Button } from "@base-ui/react/button";
import { Collapsible } from "@base-ui/react/collapsible";
import { promptName, type ModelSpeed, type ProviderId, type ReasoningEffort } from "@cerium/protocol";
import {
  ArrowRightLeft,
  Ban,
  Brain,
  Check,
  ChevronRight,
  Clock,
  CornerDownRight,
  FoldVertical,
  GitBranch,
  MessageSquareShare,
  Pencil,
  RotateCcw,
  Split,
  Workflow,
  X,
} from "lucide-react";
import { useContext, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { FileImageThumb } from "../../components/ImageThumb.tsx";
import { ProviderLogo } from "../../components/ProviderLogo.tsx";
import { ProviderMark } from "../../components/ProviderMark.tsx";
import { Tooltip } from "../../components/ui/Tooltip.tsx";
import { compactTokens, usd } from "../../lib/format.ts";
import { AgentMenuArea, type AgentActions } from "../agents/AgentMenu.tsx";
import { PermissionPrompt } from "../agents/ApprovalParts.tsx";
import { accessLabel, type AgentSummary } from "../agents/model.ts";
import type { OutgoingMessage } from "../composer/Composer.tsx";
import { segmentsOf } from "../composer/draft.ts";
import { PromptDialog } from "../composer/PromptDialog.tsx";
import { newPrompt, usePrompts } from "../composer/prompts.ts";
import { takeLaunch } from "../composer/flight.ts";
import { useMessageBox } from "../composer/messageBox.ts";
import { effortLabel, speedLabel } from "../composer/models.ts";
import { providerName } from "../threads/model.ts";
import { CopyButton } from "./CopyButton.tsx";
import { FileChip, WorkspaceFolder } from "./FileChip.tsx";
import { FoldedText } from "./FoldedText.tsx";
import { limitName, limitOutcome } from "./limit.ts";
import { Markdown } from "./Markdown.tsx";
import { MessageEditor } from "./MessageEditor.tsx";
import { MessageMenuArea } from "./MessageMenu.tsx";
import type { RoutedDecision, TranscriptBlock } from "./model.ts";
import { duration } from "./push.ts";
import { attachmentImageKey } from "./tools.ts";
import { STEP_HEADER, StepChevron, Took, TraceNode } from "./Trace.tsx";

type Block<K extends TranscriptBlock["kind"]> = Extract<TranscriptBlock, { kind: K }>;

/** A quiet button beside a message's foot, out of the way until the message is under the pointer. */
const footButton =
  "grid size-7 place-items-center rounded-md text-fg-tertiary opacity-0 transition-[color,background-color,opacity] duration-150 group-hover/user:opacity-100 hover:bg-surface-hover hover:text-fg-secondary focus-visible:opacity-100 pointer-coarse:opacity-100";

export function UserMessage({
  block,
  onEdit,
  onRestore,
  onFork,
  onImplementInWork,
  onAddTask,
}: {
  block: Block<"user">;
  /** Sends a new version of the message; resolves whether it went. Absent where it can't be edited. */
  onEdit?: ((message: OutgoingMessage) => Promise<boolean>) | undefined;
  /** Asks to restore the thread to before the message. Absent where it can't be. */
  onRestore?: (() => void) | undefined;
  /** Asks to fork the thread into a new one from the message. Absent where it can't be. */
  onFork?: (() => void) | undefined;
  /** Opens the wizard to move this chat to work and implement this message. */
  onImplementInWork?: (() => void) | undefined;
  onAddTask?: ((text: string) => void) | undefined;
}) {
  const images = block.attachments.filter((attachment) => attachment.mediaType.startsWith("image/"));
  const files = block.attachments.filter((attachment) => !attachment.mediaType.startsWith("image/"));
  const messageBox = useMessageBox();
  const folder = useContext(WorkspaceFolder);
  const { savePrompt } = usePrompts();
  const [editing, setEditing] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const text = block.text.trim();
  const editable = onEdit !== undefined && block.delivered === true;
  // A message the agent never got began nothing to go back on.
  const restorable = onRestore !== undefined && block.delivered === true;
  // The message just sent from the box flies from there into this bubble as it first shows.
  const bubble = useRef<HTMLDivElement>(null);
  const land = useEffectEvent(() => {
    if (bubble.current) takeLaunch(bubble.current, block.text);
  });
  useLayoutEffect(() => land(), []);
  if (editing && editable) {
    return <MessageEditor block={block} onSend={onEdit} onCancel={() => setEditing(false)} />;
  }
  return (
    <>
      <MessageMenuArea
        text={text}
        onCopyToMessageBox={
          messageBox
            ? () =>
                messageBox.append({
                  segments: segmentsOf(block.text.trim(), block.mentions),
                  attachments: block.attachments,
                })
            : undefined
        }
        onSavePrompt={text === "" ? undefined : () => setPromptOpen(true)}
        onEdit={editable ? () => setEditing(true) : undefined}
        onRestore={restorable ? onRestore : undefined}
        onFork={onFork}
        onImplementInWork={onImplementInWork}
        onAddTask={onAddTask}
        className="group/user relative flex max-w-[85%] flex-col items-end gap-1.5"
      >
        {editable || restorable ? (
          <div className="absolute right-full bottom-0.5 mr-1 flex">
            {restorable ? (
              <Tooltip label="Restore to before this message">
                <Button
                  aria-label="Restore to before this message"
                  onClick={onRestore}
                  className={footButton}
                >
                  <RotateCcw size={13} strokeWidth={1.75} />
                </Button>
              </Tooltip>
            ) : null}
            {editable ? (
              <Tooltip label="Edit message">
                <Button aria-label="Edit message" onClick={() => setEditing(true)} className={footButton}>
                  <Pencil size={13} strokeWidth={1.75} />
                </Button>
              </Tooltip>
            ) : null}
          </div>
        ) : null}
        {block.writtenIn === undefined ? null : (
          <p className="flex max-w-full min-w-0 items-center gap-1.5 text-meta text-fg-tertiary">
            <Split size={12} strokeWidth={1.75} className="shrink-0" />
            <span className="truncate">
              Started from <span className="font-medium text-fg-secondary">{block.writtenIn}</span>
            </span>
          </p>
        )}
        {block.sentVia === undefined ? null : (
          <p className="flex max-w-full min-w-0 items-center gap-1.5 text-meta text-fg-tertiary">
            <MessageSquareShare size={12} strokeWidth={1.75} className="shrink-0" />
            <span className="truncate">
              Sent from <span className="font-medium text-fg-secondary">{block.sentVia}</span>
            </span>
          </p>
        )}
        {block.attachments.length > 0 ? (
          <div className="flex flex-wrap justify-end gap-1.5">
            {images.map((image, index) => (
              <FileImageThumb
                key={attachmentImageKey(block.id, index)}
                path={image.path}
                name={image.name}
                galleryKey={attachmentImageKey(block.id, index)}
                className="h-32 max-w-full min-w-16"
                fit="natural"
              />
            ))}
            {files.map((file) => (
              <span key={file.path} className="text-body">
                <FileChip path={file.path} folder={false} />
              </span>
            ))}
          </div>
        ) : null}
        {block.text.trim() === "" ? null : (
          <div
            ref={bubble}
            data-find={block.id}
            data-statement
            className="max-w-full rounded-2xl rounded-br-md border border-line-subtle bg-surface-statement px-4 py-2.5 shadow-raised select-text"
          >
            <FoldedText text={block.text}>
              <Markdown text={block.text} streaming={false} user={{ mentions: block.mentions }} />
            </FoldedText>
          </div>
        )}
      </MessageMenuArea>
      {promptOpen ? (
        <PromptDialog
          key={block.id}
          title="Save as prompt"
          submit="Save prompt"
          initial={{ name: promptName(text), text, ...(folder === undefined ? {} : { folder }) }}
          folders={folder === undefined ? [] : [folder]}
          onSave={(draft) => savePrompt(newPrompt(draft))}
          open
          onOpenChange={(open) => {
            if (!open) setPromptOpen(false);
          }}
        />
      ) : null}
    </>
  );
}

/** A child's result or another agent's message, delivered to this agent as input, under the mark of the harness it came from when that agent is one of this thread's. */
export function Notice({
  block,
  roleOf,
  providerOf,
}: {
  block: Block<"notice">;
  roleOf: (agentId: string) => string;
  providerOf: (agentId: string) => ProviderId | undefined;
}) {
  const { item } = block;
  const provider = item._tag === "SystemNotice" ? undefined : providerOf(item.agentId);
  const from =
    item._tag === "ChildFinishedTurn"
      ? item.role
      : item._tag === "FromAgent"
        ? roleOf(item.agentId)
        : "Cerium";
  const verb =
    item._tag === "ChildFinishedTurn" ? "finished" : item._tag === "FromAgent" ? "wrote" : "notice";
  const rawText = item.text.trim();
  // Replace raw internal agent UUIDs like `Agent agt_01a2… (cold-offline)` with the readable role name.
  const text =
    item._tag === "SystemNotice"
      ? rawText
          .replace(/\bAgent\s+agt_[^\s]+\s+\(([^)]+)\)/g, "$1")
          .replace(/\bagent\s+agt_[^\s]+\s+\(([^)]+)\)/g, "$1")
          .replace(/\bagent\s+agt_[^\s]+\s+"([^"]+)"/g, "$1")
          .replace(/\bAgent\s+agt_[^\s]+/g, (match) => roleOf(match.replace(/^Agent\s+/, "")))
      : rawText;
  const preview = previewLine(text);
  const waiting = block.waiting ? <WaitingMark /> : null;

  // A one-liner reads best as it is; anything longer folds behind its first line.
  if (preview === text) {
    return (
      <MessageMenuArea text={text} className="flex gap-2 text-meta leading-relaxed">
        {provider !== undefined ? (
          <ProviderMark provider={provider} size="sm" />
        ) : (
          <CornerDownRight size={13} strokeWidth={1.75} className="mt-[3px] shrink-0 text-fg-tertiary" />
        )}
        <p className="min-w-0 text-fg-tertiary select-text">
          <span className="font-medium text-fg-secondary">{from}</span> {verb}: {text}
        </p>
        {waiting}
      </MessageMenuArea>
    );
  }

  return (
    <MessageMenuArea text={text}>
      <Collapsible.Root>
        <div className="flex items-center gap-2">
          <Collapsible.Trigger className="group flex min-w-0 flex-1 items-center gap-2 text-left text-meta text-fg-tertiary transition-colors hover:text-fg-secondary">
            {provider !== undefined ? (
              <ProviderMark provider={provider} size="sm" />
            ) : (
              <CornerDownRight size={13} strokeWidth={1.75} className="shrink-0" />
            )}
            <span className="shrink-0">
              <span className="font-medium text-fg-secondary">{from}</span> {verb}
            </span>
            <span className="min-w-0 truncate group-data-panel-open:hidden">{preview}</span>
            <ChevronRight
              size={13}
              className="shrink-0 transition-transform duration-200 group-data-panel-open:rotate-90"
            />
          </Collapsible.Trigger>
          {waiting}
        </div>
        <Collapsible.Panel className="h-(--collapsible-panel-height) overflow-hidden transition-[height] duration-200 ease-out-soft data-ending-style:h-0 data-starting-style:h-0">
          <div className="mt-2 ml-[5.5px] border-l border-line-strong pl-[14px] select-text">
            <Markdown text={text} streaming={false} compact />
          </div>
        </Collapsible.Panel>
      </Collapsible.Root>
    </MessageMenuArea>
  );
}

/** Another thread's message the agent reads with its next turn: it started none of its own. */
function WaitingMark() {
  return (
    <Tooltip label="Read with the agent's next turn" side="top">
      <button
        type="button"
        className="mt-px inline-flex h-[18px] shrink-0 cursor-default items-center gap-1 self-start rounded-full border border-line-subtle px-1.5 text-caption text-fg-tertiary"
      >
        <Clock size={11} strokeWidth={1.75} />
        Waiting
      </button>
    </Tooltip>
  );
}

const previewMax = 160;

/** The first line of agent markdown as plain text, cut short, for a folded notice's header. */
function previewLine(text: string) {
  const first = text.split("\n").find((line) => line.trim() !== "") ?? "";
  const plain = first
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(#{1,6}|[-*+>]|\d+\.)\s+/, "")
    .replace(/[*`~]+/g, "")
    .replace(/(^|[\s(])_+([^_]+)_+(?=[\s).,!?:;]|$)/g, "$1$2")
    .trim();
  if (first === text && plain === text && text.length <= previewMax) return text;
  return plain.length > previewMax ? `${plain.slice(0, previewMax).trimEnd()}…` : plain;
}

/** Shown while the agent works with nothing on screen moving: before its first output, between steps. */
export function Working() {
  return (
    <output className="block text-meta">
      <span className="text-shimmer">Working…</span>
    </output>
  );
}

/**
 * Where the user switched the agent to another model, or just its effort or speed, or handed it to
 * another harness. A model's speed is said only past standard, where it costs more.
 */
export function ModelSwitch({
  provider,
  model,
  effort,
  speed,
  change,
}: {
  /** The harness it runs on from here. */
  provider: ProviderId;
  /** The model as people know it. */
  model: string;
  effort?: ReasoningEffort;
  speed?: ModelSpeed;
  change: "model" | "effort" | "speed" | "handoff";
}) {
  const settings = [
    ...(effort ? [effortLabel[effort]] : []),
    ...(speed && speed !== "standard" ? [speedLabel[speed]] : []),
  ]
    .map((label) => ` · ${label}`)
    .join("");
  return (
    <p className="flex items-center gap-2 text-meta text-fg-tertiary">
      {change === "handoff" ? (
        <ProviderLogo provider={provider} size={13} className="shrink-0 text-fg-secondary" />
      ) : (
        <ArrowRightLeft size={13} strokeWidth={1.75} className="shrink-0" />
      )}
      <span className="min-w-0 truncate">
        {change === "effort" ? (
          <>Effort set to {effort ? effortLabel[effort] : ""}</>
        ) : change === "speed" ? (
          <>Speed set to {speed ? speedLabel[speed] : ""}</>
        ) : change === "handoff" ? (
          <>
            Continued on{" "}
            <span className="font-medium text-fg-secondary">
              {providerName[provider]} · {model}
            </span>
            {settings}
          </>
        ) : (
          <>
            Switched to <span className="font-medium text-fg-secondary">{model}</span>
            {settings}
          </>
        )}
      </span>
    </p>
  );
}

/**
 * The agent's harness ran out of usage: that, and while the thread waits for the limit to reset, until
 * when, then that it went on.
 */
export function LimitNote({ block }: { block: Block<"limit"> }) {
  // Read once, so the line doesn't change under the reader as the clock passes midnight.
  const [now] = useState(() => Date.now());
  const outcome = limitOutcome(block, now);
  return (
    <p className="flex items-center gap-2 text-meta text-fg-tertiary">
      <Clock size={13} strokeWidth={1.75} className="shrink-0" />
      <span className="min-w-0 truncate">
        {limitName(block)}
        {outcome ? <span className="text-fg-secondary"> · {outcome}</span> : null}
      </span>
    </p>
  );
}

/**
 * Where the harness compacted the conversation: whether on its own, its size before and after, and
 * unfolded, the summary it carries on with, as far as the harness says.
 */
export function Compaction({ block }: { block: Block<"compacted"> }) {
  const { tokensBefore, tokensAfter, summary } = block;
  const sizes =
    tokensBefore !== undefined && tokensAfter !== undefined
      ? `${compactTokens(tokensBefore)} → ${compactTokens(tokensAfter)}`
      : tokensBefore !== undefined
        ? `from ${compactTokens(tokensBefore)}`
        : undefined;
  const line = (
    <>
      <FoldVertical size={13} strokeWidth={1.75} className="shrink-0" />
      <span className="min-w-0 truncate">
        {block.trigger === "auto" ? "Compacted automatically" : "Compacted"}
        {sizes ? <span className="tabular-nums"> · {sizes}</span> : null}
      </span>
    </>
  );
  const text = summary?.trim();
  if (!text) return <p className="flex items-center gap-2 text-meta text-fg-tertiary">{line}</p>;
  return (
    <MessageMenuArea text={text}>
      <Collapsible.Root>
        <Collapsible.Trigger className="group flex max-w-full min-w-0 items-center gap-2 text-left text-meta text-fg-tertiary transition-colors hover:text-fg-secondary">
          {line}
          <ChevronRight
            size={13}
            className="shrink-0 transition-transform duration-200 group-data-panel-open:rotate-90"
          />
        </Collapsible.Trigger>
        <Collapsible.Panel className="h-(--collapsible-panel-height) overflow-hidden transition-[height] duration-200 ease-out-soft data-ending-style:h-0 data-starting-style:h-0">
          <div
            data-find={block.id}
            className="mt-2 ml-[5.5px] border-l border-line-strong pl-[14px] select-text"
          >
            <Markdown text={text} streaming={false} compact />
          </div>
        </Collapsible.Panel>
      </Collapsible.Root>
    </MessageMenuArea>
  );
}

/** Where an imported thread began: the harness its session came from, and whether its history came too. */
export function ImportedFrom({ block }: { block: Block<"imported"> }) {
  const harness = providerName[block.provider];
  return (
    <div className="flex flex-col gap-1 text-meta text-fg-tertiary">
      <p className="flex items-center gap-2">
        <ProviderLogo provider={block.provider} size={13} className="shrink-0 text-fg-secondary" />
        <span className="min-w-0 truncate">
          Imported from <span className="font-medium text-fg-secondary">{harness}</span>
        </span>
      </p>
      {block.unavailable === undefined ? null : (
        <p className="pl-5" title={block.unavailable.detail}>
          {harness} couldn't give this session's history. Your next message picks it up where it left off.
        </p>
      )}
    </div>
  );
}

/** A thought, as a step of its run's trace (Trace.tsx), or alone where no call follows it. */
export function Reasoning({ block }: { block: Block<"reasoning"> }) {
  return (
    <Collapsible.Root data-row className="flex">
      <TraceNode>
        <Brain size={13} strokeWidth={1.75} className="text-fg-tertiary" />
      </TraceNode>
      <div className="min-w-0 flex-1">
        <Collapsible.Trigger className={STEP_HEADER}>
          <span className="flex h-7 w-full items-center gap-2 px-1.5 max-md:h-9">
            {block.streaming ? (
              <span className="text-shimmer font-medium">Thinking</span>
            ) : (
              <span className="font-medium text-fg-secondary transition-colors group-hover/step:text-fg-primary">
                Thought
              </span>
            )}
            <span className="ml-auto flex shrink-0 items-center gap-1.5">
              <Took
                startedAt={block.startedAt}
                endedAt={block.streaming ? undefined : (block.endedAt ?? block.startedAt)}
              />
              <StepChevron />
            </span>
          </span>
        </Collapsible.Trigger>
        <Collapsible.Panel className="h-(--collapsible-panel-height) overflow-hidden transition-[height] duration-200 ease-out-soft data-ending-style:h-0 data-starting-style:h-0">
          {/* Reasoning is written as markdown too: paragraphs, lists and bold run-in headings. */}
          <div className="pt-0.5 pr-1.5 pb-3 pl-2 select-text">
            <Markdown text={block.text} streaming={block.streaming} compact />
          </div>
        </Collapsible.Panel>
      </div>
    </Collapsible.Root>
  );
}

/** A spawned agent as its card shows it; `needsYou` while a request of its waits on the user. */
export type ChildState = "running" | "needsYou" | "idle" | "stopped" | "failed";

/** A spawned agent's row in the roster: its harness, role, model and access, and how it's getting on. Opens the agent in the agents panel; right-click for its menu. */
export function SpawnCard({
  block,
  state,
  agent,
  actions,
}: {
  block: Block<"spawn">;
  state: ChildState;
  /** The child's live record, once it has one. */
  agent?: AgentSummary | undefined;
  actions: AgentActions;
}) {
  // While it works, the row says what it's on, when its harness keeps a plan; otherwise its worktree or access.
  const step = state === "running" ? agent?.todos.find((todo) => todo.status === "inProgress") : undefined;
  const branch = block.worktree?.branch ?? agent?.worktree?.branch;
  const card = (
    <Button
      onClick={() => actions.onShow?.(block.childId)}
      title={`${block.model} · ${accessLabel[block.access]}${branch ? ` · ${branch}` : ""}`}
      className="col-span-full grid grid-cols-subgrid items-center px-3 py-2 text-left transition-colors hover:bg-surface-hover data-popup-open:bg-surface-hover max-md:py-2.5"
    >
      <ProviderMark provider={block.provider} className="max-md:row-span-2 max-md:row-start-1" />
      <span className="min-w-0 truncate text-body font-medium text-fg-primary max-md:col-start-2 max-md:row-start-1 max-md:text-[15px]">
        <AgentRoleLabel agent={{ role: block.role, parentId: "lead" }} fallback={block.role} />
      </span>
      <span className="flex min-w-0 items-baseline gap-2 text-meta max-md:col-start-2 max-md:row-start-2 max-md:text-[13px]">
        <span className="shrink-0 text-fg-secondary">{block.model}</span>
        {branch ? (
          <span className="inline-flex min-w-0 shrink items-center gap-1 truncate font-mono text-caption text-fg-tertiary">
            <GitBranch size={11} strokeWidth={1.75} className="shrink-0" />
            <span className="truncate">{branch}</span>
          </span>
        ) : null}
        <span className="min-w-0 truncate text-fg-tertiary">
          {step?.activeText ?? step?.text ?? (branch ? "" : accessLabel[block.access])}
        </span>
      </span>
      <span className="justify-self-end max-md:col-start-3 max-md:row-span-2 max-md:row-start-1">
        <AgentState state={state} />
      </span>
    </Button>
  );
  return agent ? (
    <AgentMenuArea agent={agent} actions={actions} card>
      {card}
    </AgentMenuArea>
  ) : (
    card
  );
}

/**
 * A request to start an agent that waits for the user's approval. It makes no card until the user
 * says yes, so a quiet line records that it was made; a refusal arrives as a notice.
 */
export function SpawnAsk({ call }: { call: Block<"tool"> }) {
  const input =
    typeof call.input === "object" && call.input !== null ? (call.input as Record<string, unknown>) : {};
  const role = typeof input["role"] === "string" ? input["role"] : "an agent";
  const model = typeof input["model"] === "string" ? input["model"] : undefined;
  return (
    <p className="flex items-center gap-2 text-meta text-fg-tertiary">
      <Workflow size={13} strokeWidth={1.75} className="shrink-0" />
      <span className="min-w-0 truncate">
        Asked to start <span className="font-medium text-fg-secondary">{role}</span>
        {model ? ` on ${model}` : ""}
      </span>
    </p>
  );
}

function AgentState({ state }: { state: ChildState }) {
  return (
    <span
      className={`flex shrink-0 items-center gap-1 text-caption ${state === "needsYou" ? "text-attention-text" : "text-fg-tertiary"}`}
    >
      {state === "running" ? (
        <span className="relative grid size-2 place-items-center">
          <span className="absolute size-2 animate-ping rounded-full bg-running/45" />
          <span className="size-1.5 rounded-full bg-running" />
        </span>
      ) : state === "needsYou" ? (
        <span className="mx-px size-1.5 rounded-full bg-attention" />
      ) : state === "failed" ? (
        <X size={11} strokeWidth={2.5} className="text-error-text" />
      ) : state === "stopped" ? (
        <Ban size={11} strokeWidth={2} className="text-fg-tertiary" />
      ) : (
        <Check size={11} strokeWidth={2.5} className="text-success-text" />
      )}
      {
        { running: "Working", needsYou: "Needs you", idle: "Done", stopped: "Stopped", failed: "Failed" }[
          state
        ]
      }
    </span>
  );
}

export type PermissionAnswer = (decision: "allow" | "deny", scope: "once" | "session") => void;

export function PermissionCard({
  block,
  expired,
  from,
  keys,
  onAnswer,
}: {
  block: Block<"permission">;
  /** Who is asking, when it isn't the agent whose transcript this is. */
  from?: ReactNode;
  /** The agent stopped before anyone answered, so the request can't be answered any more. */
  expired: boolean;
  /** The buttons name the keys that answer this request (the one at the front of the tray). */
  keys?: boolean;
  onAnswer?: PermissionAnswer;
}) {
  if (block.resolution !== undefined || expired) {
    const { decision, scope } = block.resolution ?? {};
    return (
      <div className="flex items-center gap-2 text-meta text-fg-tertiary">
        {decision === "allow" ? (
          <Check size={12} strokeWidth={2.5} />
        ) : decision === "deny" ? (
          <X size={12} strokeWidth={2.5} />
        ) : (
          <Ban size={12} strokeWidth={2} />
        )}
        {decision === undefined
          ? "Not answered before the agent stopped"
          : decision === "allow"
            ? scope === "session"
              ? "Allowed for this chat"
              : "Allowed once"
            : "Denied"}
        <span className="text-fg-disabled">·</span>
        {block.summary}
      </div>
    );
  }

  return <PermissionPrompt request={block} from={from} keys={keys === true} onAnswer={onAnswer} />;
}

/** Why a turn ended early, which the conversation otherwise leaves unsaid. */
const stoppedNote = {
  interrupted: { text: "Stopped", Icon: Ban },
  steered: { text: "Steered by your message", Icon: CornerDownRight },
  maxTurns: { text: "Stopped at the turn limit", Icon: Ban },
} as const;

/** Why the effort router didn't pick the level itself. */
const keptReason = (routed: RoutedDecision): string => {
  switch (routed.kept) {
    case "cache":
      return "Changing it would restart this model's prompt cache";
    case "recovering":
      return "The last turn failed, so the level doesn't drop";
    case "fallback":
      return "The router couldn't tell what this turn asks for";
    case "unsure":
      return "The router couldn't tell which level this turn needs";
    case "timeout":
      return "The router didn't answer in time";
    default:
      return routed.detail ?? "The router couldn't decide";
  }
};

/** The turn ran at the user's fallback level, rather than keeping the one it had. */
const fellBack = (routed: RoutedDecision): boolean =>
  routed.kept !== undefined &&
  routed.kept !== "cache" &&
  routed.kept !== "recovering" &&
  routed.baselineEffort !== undefined &&
  routed.effort === routed.baselineEffort;

/** The level the effort router ran a turn at, in its footer, with how it decided under the pointer. */
function RoutedEffort({ routed }: { routed: RoutedDecision }) {
  const level = routed.effort === undefined ? "" : effortLabel[routed.effort];
  const facts = [
    routed.kept === undefined && routed.confidence !== undefined
      ? `${Math.round(routed.confidence * 100)}% distribution confidence`
      : undefined,
    routed.ms === undefined ? undefined : `${(routed.ms / 1000).toFixed(1)} s`,
    routed.costUsd === undefined ? undefined : `$${Number(routed.costUsd.toPrecision(2))}`,
  ].filter((fact) => fact !== undefined);
  return (
    <Tooltip
      side="top"
      label={
        <span className="flex flex-col gap-0.5">
          <span className="font-medium">
            {routed.kept === undefined
              ? `Auto picked ${level}`
              : fellBack(routed)
                ? `Auto fell back to ${level}`
                : `Auto kept ${level}`}
          </span>
          {routed.kept === undefined ? null : <span className="text-fg-secondary">{keptReason(routed)}</span>}
          {fellBack(routed) ? <span className="text-fg-tertiary">The level picked beside Auto</span> : null}
          {facts.length > 0 ? (
            <span className="text-fg-tertiary tabular-nums">{facts.join(" · ")}</span>
          ) : null}
        </span>
      }
    >
      <Button className="-mx-1 rounded-sm px-1 transition-colors hover:text-fg-secondary">
        {level} effort
      </Button>
    </Tooltip>
  );
}

/**
 * The end of a response: a button that copies it, and what the turn cost. The transcript shows it
 * under the latest response, and under earlier ones while the pointer is over them.
 */
export function TurnFooter({
  block,
  text,
  routed,
}: {
  block: Block<"turnEnd">;
  text: string;
  /** What the effort router decided for the turn, for an agent on Auto. */
  routed?: RoutedDecision | undefined;
}) {
  const stopped =
    block.stopReason in stoppedNote ? stoppedNote[block.stopReason as keyof typeof stoppedNote] : undefined;
  // A turn stopped before the model answered reports nothing used, which isn't worth a line.
  const usage =
    block.usage !== undefined && block.usage.inputTokens + block.usage.outputTokens > 0
      ? block.usage
      : undefined;
  // A turn over in a moment needs no clock.
  const worked =
    block.startedAt !== undefined && block.endedAt !== undefined && block.endedAt - block.startedAt >= 1_000
      ? duration(block.endedAt - block.startedAt)
      : undefined;
  if (usage === undefined && text === "" && stopped === undefined && routed === undefined) return null;
  return (
    <div className="flex min-h-6 items-center gap-2.5 text-caption text-fg-tertiary tabular-nums">
      {text === "" ? null : <CopyButton text={text} label="Copy response" className="-ml-1.5" />}
      {worked === undefined ? null : <span>Worked {worked}</span>}
      {routed === undefined ? null : <RoutedEffort routed={routed} />}
      {stopped === undefined ? null : (
        <span className="flex items-center gap-1">
          <stopped.Icon size={11} strokeWidth={2} />
          {stopped.text}
        </span>
      )}
      {usage === undefined ? null : (
        <span className="flex items-center gap-2" title="Input counts cached tokens too">
          <span>{compactTokens(usage.inputTokens)} in</span>
          <span>{compactTokens(usage.outputTokens)} out</span>
          {usage.costUsd === undefined ? null : <span>{usd(usage.costUsd)}</span>}
        </span>
      )}
    </div>
  );
}
