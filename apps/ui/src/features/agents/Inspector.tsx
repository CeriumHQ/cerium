import { Button } from "@base-ui/react/button";
import type { AccessMode, TeamRole } from "@cerium/protocol";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  CircleStop,
  Eye,
  FilePen,
  GitBranch,
  MessageSquareText,
  OctagonX,
  Pause,
  ShieldCheck,
  ShieldOff,
  ShieldQuestion,
  Square,
  X,
  type LucideIcon,
} from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { use, useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { settingsAtom } from "../../backend/atoms.ts";
import { ProviderLogo } from "../../components/ProviderLogo.tsx";
import { ProviderMark } from "../../components/ProviderMark.tsx";
import { AgentRoleLabel } from "../teams/TeamParts.tsx";
import { roleModelLabel, rolesWaiting, ThreadTeamContext } from "../teams/teams.ts";
import { useModels } from "../composer/models.ts";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { IconButton } from "../../components/ui/IconButton.tsx";
import { ScrollArea } from "../../components/ui/ScrollArea.tsx";
import { compactTokens, plainExcerpt, usd } from "../../lib/format.ts";
import { dateTime, whenAgo } from "../../lib/time.ts";
import { effortLabel, speedLabel } from "../composer/models.ts";
import { useShortcut } from "../../lib/shortcuts.ts";
import { providerName } from "../threads/model.ts";
import { Markdown } from "../transcript/Markdown.tsx";
import { AgentMenuArea, StopAgentDialog, type AgentActions } from "./AgentMenu.tsx";
import { ContextBar, ContextRing } from "./ContextMeter.tsx";
import {
  AgentApproval,
  AgentQuestion,
  LeadSpawnRequest,
  type AnswerApproval,
  type AnswerQuestion,
  type AnswerSpawn,
} from "./ApprovalTray.tsx";
import { Plan } from "./Plan.tsx";
import {
  accessLabel,
  agentMenuPlan,
  displayState,
  stateLabel,
  statusCounts,
  stopAllScope,
  threadUsage,
  type AgentSummary,
} from "./model.ts";

const accessIcon: Record<AccessMode, LucideIcon> = {
  readOnly: Eye,
  ask: ShieldQuestion,
  acceptEdits: FilePen,
  auto: ShieldCheck,
  fullAccess: ShieldOff,
};

interface InspectorProps {
  readonly agents: ReadonlyArray<AgentSummary>;
  /** The agent whose details show; the lead until another is picked. */
  readonly selectedId: string | undefined;
  readonly onSelect: (agentId: string) => void;
  readonly onClose: () => void;
  /** Moves to the composer, which messages the lead. */
  readonly onMessageLead?: () => void;
  readonly onInterrupt?: (agentId: string) => void;
  readonly onStop?: (agentId: string) => void;
  /** Asks to stop every agent and deny every request in the thread; offered while any is left to stop. */
  readonly onStopAll?: () => void;
  /** Answers a request a child is waiting on; the lead's own are answered in the transcript. */
  readonly onAnswerApproval?: AnswerApproval;
  /** Answers the lead's request to start an agent. */
  readonly onAnswerSpawn?: AnswerSpawn;
  /** Answers a child's questions; the lead's own are answered in the transcript. */
  readonly onAnswerQuestion?: AnswerQuestion;
}

const statusWords = {
  needsYou: (count: number) => (count === 1 ? "1 needs you" : `${count} need you`),
  running: (count: number) => `${count} working`,
  failed: (count: number) => `${count} failed`,
} as const;

const statusTone = {
  needsYou: "text-attention-text",
  running: "text-fg-tertiary",
  failed: "text-error-text",
} as const;

/** The thread's agents: who is doing what, what they cost, and controls for each. */
export function Inspector({
  agents,
  selectedId,
  onSelect,
  onClose,
  onMessageLead,
  onInterrupt,
  onStop,
  onStopAll,
  onAnswerApproval,
  onAnswerSpawn,
  onAnswerQuestion,
}: InspectorProps) {
  const root = useRef<HTMLDivElement>(null);
  const details = useRef<HTMLElement>(null);
  const [finishedOpenOverride, setFinishedOpenOverride] = useState<boolean>();
  // Esc closes the panel while focus is inside it, unless a menu or dialog there used the key first.
  const onEscape = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.key === "Escape" && !event.defaultPrevented && root.current?.contains(document.activeElement)) {
      onClose();
    }
  });
  useEffect(() => {
    const listener = (event: globalThis.KeyboardEvent) => onEscape(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
  const stopAllKeys = useShortcut("stop-all");
  const agentsKeys = useShortcut("toggle-agents");
  const team = use(ThreadTeamContext);
  const models = useModels();
  const lead = agents.find((agent) => agent.parentId === undefined);
  if (lead === undefined) return null;
  const children = agents.filter((agent) => agent.parentId === lead.id);
  const selected = agents.find((agent) => agent.id === selectedId) ?? lead;
  // A team's roles the lead hasn't started yet wait under the agents, so the whole team shows.
  const waiting = team ? rolesWaiting(team, agents) : [];
  const solo = children.length === 0 && waiting.length === 0;
  const isActiveChild = (agent: AgentSummary) => {
    const state = displayState(agent);
    return state === "running" || state === "queued" || state === "needsYou";
  };
  const activeChildren = children.filter(isActiveChild);
  const finishedChildren = children.filter((child) => !isActiveChild(child));
  const autoFoldFinished = finishedChildren.length > 4 && activeChildren.length > 0;
  const finishedSelected = finishedChildren.some((child) => child.id === selected.id);
  const finishedOpen = finishedOpenOverride ?? (!autoFoldFinished || finishedSelected);
  const doneCount = finishedChildren.filter((child) => displayState(child) === "done").length;
  const failedCount = finishedChildren.filter((child) => displayState(child) === "failed").length;
  const stoppedCount = finishedChildren.filter((child) => displayState(child) === "stopped").length;
  const finishedSummary = [
    doneCount > 0 ? `${doneCount} done` : undefined,
    failedCount > 0 ? `${failedCount} failed` : undefined,
    stoppedCount > 0 ? `${stoppedCount} stopped` : undefined,
  ]
    .filter((part) => part !== undefined)
    .join(", ");
  const actions: AgentActions = {
    ...(onMessageLead ? { onMessageLead } : {}),
    ...(onInterrupt ? { onInterrupt } : {}),
    ...(onStop ? { onStop } : {}),
  };

  // With many agents the details sit below the screen: bring them up once one is picked.
  const pick = (agentId: string) => {
    onSelect(agentId);
    requestAnimationFrame(() =>
      details.current?.scrollIntoView({
        block: "nearest",
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      }),
    );
  };

  const counts = statusCounts(agents);
  const scope = stopAllScope(agents);
  const canStopAll = onStopAll !== undefined && (scope.agents > 0 || scope.approvals > 0);

  return (
    <div ref={root} className="flex h-full flex-col">
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line-subtle pr-1.5 pl-3 max-md:h-12 max-md:pl-4">
        <span className="text-body font-medium text-fg-primary max-md:text-[15px] max-md:font-semibold">
          {solo ? "Agent" : "Agents"}
        </span>
        {solo ? null : (
          <span className="flex min-w-0 items-center gap-1.5 truncate text-meta tabular-nums max-md:text-[13px]">
            {counts.map(({ state, count }) => (
              <span key={state} className={statusTone[state]}>
                {statusWords[state](count)}
              </span>
            ))}
          </span>
        )}
        {canStopAll ? (
          <IconButton
            icon={OctagonX}
            label="Stop everything"
            shortcut={stopAllKeys}
            onClick={onStopAll}
            className="ml-auto text-error-text/80 hover:text-error-text max-md:size-10"
          />
        ) : null}
        <IconButton
          icon={X}
          label="Close"
          shortcut={agentsKeys}
          onClick={onClose}
          className={`max-md:size-10 ${canStopAll ? "" : "ml-auto"}`}
        />
      </header>

      <ScrollArea className="flex-1">
        {solo ? null : (
          <div className="flex flex-col gap-1 p-1.5">
            <ul aria-label="Agents" className="flex flex-col gap-px">
              <AgentRow agent={lead} selected={selected.id === lead.id} onSelect={pick} actions={actions} />
              {activeChildren.map((child, index) => (
                <AgentRow
                  key={child.id}
                  agent={child}
                  selected={selected.id === child.id}
                  onSelect={pick}
                  actions={actions}
                  branch={index === activeChildren.length - 1 && waiting.length === 0 ? "last" : "middle"}
                />
              ))}
              {waiting.map((role, index) => (
                <WaitingRow
                  key={role.id}
                  role={role}
                  model={roleModelLabel(models, role)}
                  last={index === waiting.length - 1}
                />
              ))}
            </ul>
            {finishedChildren.length > 0 ? (
              <div className="flex flex-col gap-px pt-0.5">
                {finishedChildren.length > 4 ? (
                  <button
                    type="button"
                    aria-expanded={finishedOpen}
                    onClick={() => setFinishedOpenOverride(!finishedOpen)}
                    className="flex h-7 items-center gap-1.5 rounded-md px-2 text-left text-caption text-fg-tertiary transition-colors hover:bg-surface-hover hover:text-fg-secondary"
                  >
                    <ChevronRight
                      size={12}
                      strokeWidth={2}
                      className={`shrink-0 transition-transform ${finishedOpen ? "rotate-90" : ""}`}
                    />
                    <span className="font-medium text-fg-secondary">{finishedChildren.length} finished</span>
                    {finishedSummary ? (
                      <span className="min-w-0 flex-1 truncate text-right">{finishedSummary}</span>
                    ) : null}
                  </button>
                ) : activeChildren.length > 0 ? (
                  <p className="px-2 pt-1 pb-0.5 text-caption text-fg-tertiary">
                    Finished{finishedSummary ? ` · ${finishedSummary}` : ""}
                  </p>
                ) : null}
                {finishedOpen ? (
                  <ul aria-label="Finished agents" className="flex flex-col gap-px">
                    {finishedChildren.map((child, index) => (
                      <AgentRow
                        key={child.id}
                        agent={child}
                        selected={selected.id === child.id}
                        onSelect={pick}
                        actions={actions}
                        branch={index === finishedChildren.length - 1 ? "last" : "middle"}
                      />
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </div>
        )}

        <AgentDetails
          ref={details}
          agent={selected}
          actions={actions}
          bare={solo}
          {...(selected.id !== lead.id ? { onBackToLead: () => pick(lead.id) } : {})}
          {...(selected.id === lead.id && onMessageLead ? { onMessage: onMessageLead } : {})}
          {...(selected.id !== lead.id && onAnswerApproval ? { onAnswerApproval } : {})}
          {...(selected.id === lead.id && onAnswerSpawn ? { onAnswerSpawn } : {})}
          {...(selected.id !== lead.id && onAnswerQuestion ? { onAnswerQuestion } : {})}
        />
        {solo ? null : <ThreadUsage agents={agents} />}
      </ScrollArea>
    </div>
  );
}

function AgentRow({
  agent,
  selected,
  onSelect,
  actions,
  branch,
}: {
  agent: AgentSummary;
  selected: boolean;
  onSelect: (agentId: string) => void;
  actions: AgentActions;
  /** Children draw a tree connector back to the lead. */
  branch?: "middle" | "last";
}) {
  const activeStep =
    displayState(agent) === "running" ? agent.todos.find((todo) => todo.status === "inProgress") : undefined;
  const subline = activeStep?.activeText ?? activeStep?.text ?? agent.worktree?.branch;
  return (
    <li>
      <AgentMenuArea agent={agent} actions={actions}>
        <Button
          aria-current={selected ? "true" : undefined}
          onClick={() => onSelect(agent.id)}
          title={
            agent.parentId === undefined
              ? `Lead · ${agent.model}`
              : `${agent.role} · ${agent.model} · click to inspect live transcript`
          }
          className={`relative flex w-full flex-col justify-center rounded-md pr-2 text-left text-meta transition-colors data-popup-open:bg-surface-active ${
            subline ? "min-h-11 py-1.5" : "h-8 max-md:h-11"
          } max-md:text-[14px] ${branch ? "pl-7" : "pl-2"} ${
            selected ? "bg-surface-selected text-fg-primary" : "text-fg-secondary hover:bg-surface-hover"
          }`}
        >
          {branch ? (
            <>
              <span
                className={`absolute left-[15px] w-px bg-line-strong ${branch === "last" ? "top-0 h-4" : "inset-y-0"}`}
              />
              <span className="absolute top-4 left-[15px] h-px w-2 bg-line-strong" />
            </>
          ) : null}
          <span className="flex w-full min-w-0 items-center gap-2">
            <ProviderMark provider={agent.provider} size="sm" />
            <span className="min-w-0 shrink-0 font-medium text-fg-primary">
              <AgentRoleLabel agent={agent} fallback={agent.parentId === undefined ? "Lead" : agent.role} />
            </span>
            <span className="min-w-0 flex-1 truncate text-fg-tertiary">{agent.model}</span>
            <ContextRing context={agent.context} />
            <StateBadge agent={agent} />
          </span>
          {subline ? (
            <span className="mt-0.5 flex w-full min-w-0 items-center gap-1 pl-5 text-caption text-fg-tertiary">
              {activeStep === undefined && agent.worktree ? (
                <GitBranch size={10} strokeWidth={1.75} className="shrink-0" />
              ) : null}
              <span
                className={`min-w-0 truncate ${
                  activeStep === undefined && agent.worktree ? "font-mono" : ""
                }`}
              >
                {subline}
              </span>
            </span>
          ) : null}
        </Button>
      </AgentMenuArea>
    </li>
  );
}

/** A role of the thread's team that has no agent yet: where it will join the tree, and on what. */
function WaitingRow({ role, model, last }: { role: TeamRole; model: string; last: boolean }) {
  return (
    <li
      title={`${role.name} · ${model} · the lead hasn't started it yet`}
      className="relative flex h-8 items-center gap-2 pr-2 pl-7 text-meta text-fg-tertiary max-md:h-11 max-md:text-[14px]"
    >
      <span className={`absolute left-[15px] w-px bg-line-strong ${last ? "top-0 h-4" : "inset-y-0"}`} />
      <span className="absolute top-4 left-[15px] h-px w-2 bg-line-strong" />
      <ProviderMark provider={role.provider} size="sm" className="opacity-50" />
      <span className="shrink-0 font-medium text-fg-secondary">{role.name}</span>
      <span className="min-w-0 flex-1 truncate">{model}</span>
      <span className="flex shrink-0 items-center gap-1.5 text-caption max-md:text-[12px]">
        <span className="size-1.5 rounded-full border border-dashed border-fg-tertiary" />
        Not started
      </span>
    </li>
  );
}

function StateBadge({ agent, plain = false }: { agent: AgentSummary; plain?: boolean }) {
  const state = displayState(agent);
  return (
    <span
      className={`flex shrink-0 items-center gap-1.5 ${plain ? "text-meta max-md:text-[14px]" : "text-caption max-md:text-[12px]"} ${
        state === "needsYou"
          ? "text-attention-text"
          : state === "failed"
            ? "text-error-text"
            : plain
              ? "text-fg-primary"
              : "text-fg-tertiary"
      }`}
    >
      {state === "running" ? (
        <span className="relative grid size-2 place-items-center">
          <span className="absolute size-2 animate-ping rounded-full bg-running/45" />
          <span className="size-1.5 rounded-full bg-running" />
        </span>
      ) : state === "needsYou" ? (
        <span className="size-1.5 rounded-full bg-attention ring-[3px] ring-attention/28" />
      ) : state === "failed" ? (
        <span className="size-1.5 rounded-full bg-error" />
      ) : state === "done" ? (
        <Check size={11} strokeWidth={2.5} className="text-success-text" />
      ) : state === "queued" ? (
        <span className="size-1.5 rounded-full border border-fg-tertiary" />
      ) : state === "stopped" ? (
        <Square size={8} fill="currentColor" />
      ) : (
        <span className="size-1.5 rounded-full bg-fg-disabled" />
      )}
      {stateLabel(agent)}
    </span>
  );
}

const actionButton =
  "flex h-7 items-center gap-1.5 rounded-md px-2.5 text-meta transition-colors max-md:h-10 max-md:px-3.5 max-md:text-[14px]";
const quietAction = "text-fg-secondary hover:bg-surface-hover hover:text-fg-primary";

/** One fact about an agent: what it is on the left, its value against the panel's right edge. */
function Fact({ label, title, children }: { label: string; title?: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-fg-tertiary">{label}</dt>
      <dd
        {...(title === undefined ? {} : { title })}
        className="flex min-w-0 items-center justify-end gap-1.5 text-fg-secondary tabular-nums"
      >
        {children}
      </dd>
    </>
  );
}

function AgentDetails({
  ref,
  agent,
  actions,
  bare,
  onBackToLead,
  onMessage,
  onAnswerApproval,
  onAnswerSpawn,
  onAnswerQuestion,
}: {
  ref: React.Ref<HTMLElement>;
  agent: AgentSummary;
  actions: AgentActions;
  /** The only agent: no list names it or its state, so the details do. */
  bare: boolean;
  /** Returns the main pane from a child transcript back to the lead. */
  onBackToLead?: () => void;
  /** Absent where Cerium can't message this agent from here yet. */
  onMessage?: () => void;
  onAnswerApproval?: AnswerApproval;
  onAnswerSpawn?: AnswerSpawn;
  onAnswerQuestion?: AnswerQuestion;
}) {
  const AccessIcon = accessIcon[agent.access];
  const settings = useAtomValue(settingsAtom);
  const routerOn = AsyncResult.isSuccess(settings) && settings.value.effortRouter.enabled;
  const [confirmingStop, setConfirmingStop] = useState(false);
  const failed = agent.state === "failed";
  const ended = failed || agent.state === "stopped";
  const plan = agentMenuPlan(agent, { card: false, canMessage: onMessage !== undefined });
  const { inputTokens, outputTokens, costUsd } = agent.usage;
  const reported = inputTokens + outputTokens > 0;
  // A lone agent is named by its model, as no list names it; one of a team by its part in it.
  const tuning = [
    agent.effort ? `${agent.autoEffort && routerOn ? "Auto, " : ""}${effortLabel[agent.effort]}` : undefined,
    agent.speed && agent.speed !== "standard" ? speedLabel[agent.speed] : undefined,
  ].filter((part) => part !== undefined);
  const tuned = (bare ? tuning : [agent.model, ...tuning]).join(" · ");
  // The lead's own requests are answered in the conversation, so the panel points there.
  const asksInConversation =
    agent.parentId === undefined && (agent.approvals.length > 0 || agent.questions.length > 0);
  return (
    <section
      ref={ref}
      className="flex flex-col gap-3 border-t border-line-subtle px-3 py-3 max-md:px-4"
      aria-label="Agent details"
    >
      <div className="flex items-center gap-2.5">
        <ProviderMark provider={agent.provider} />
        <div className="flex min-w-0 flex-1 flex-col">
          <p
            className="truncate text-body font-medium text-fg-primary max-md:text-[15px]"
            title={agent.model}
          >
            {bare ? (
              agent.model
            ) : (
              <AgentRoleLabel agent={agent} fallback={agent.parentId === undefined ? "Lead" : agent.role} />
            )}
          </p>
          {tuned === "" ? null : (
            <p className="truncate text-meta text-fg-tertiary max-md:text-[13px]">{tuned}</p>
          )}
        </div>
        {bare ? (
          <span className="shrink-0 rounded-full bg-surface-hover px-2.5 py-0.5">
            <StateBadge agent={agent} plain />
          </span>
        ) : null}
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1.5 text-meta max-md:text-[14px]">
        <Fact label="Access">
          <AccessIcon size={12} strokeWidth={1.75} className="shrink-0 text-fg-tertiary" />
          <span className="truncate">{accessLabel[agent.access]}</span>
        </Fact>
        {agent.worktree ? (
          <Fact label="Branch" title={agent.worktree.root}>
            <GitBranch size={12} strokeWidth={1.75} className="shrink-0 text-fg-tertiary" />
            <span className="truncate font-mono text-caption">{agent.worktree.branch}</span>
          </Fact>
        ) : null}
        <Fact label="Started" title={dateTime(agent.startedAt)}>
          <span className="truncate first-letter:uppercase">{whenAgo(agent.startedAt)}</span>
        </Fact>
        {/* Usage arrives when a turn ends; until then there is nothing to count. Not every harness reports a cost. */}
        {reported ? (
          <Fact label="Tokens">
            <span>{compactTokens(inputTokens)} in</span>
            <span>{compactTokens(outputTokens)} out</span>
          </Fact>
        ) : null}
        {reported && costUsd !== undefined ? <Fact label="Cost">{usd(costUsd)}</Fact> : null}
        {agent.context ? (
          <Fact label="Context">
            <ContextBar context={agent.context} />
          </Fact>
        ) : null}
      </dl>

      {onAnswerApproval && agent.approvals.length > 0 ? (
        <AgentApproval agent={agent} named={false} onAnswer={onAnswerApproval} />
      ) : null}
      {onAnswerSpawn && agent.spawns.length > 0 ? (
        <LeadSpawnRequest lead={agent} onAnswer={onAnswerSpawn} />
      ) : null}
      {onAnswerQuestion && agent.questions.length > 0 ? (
        <AgentQuestion agent={agent} onAnswer={onAnswerQuestion} />
      ) : null}
      {asksInConversation ? (
        <p className="flex items-center gap-1.5 text-meta text-attention-text max-md:text-[14px]">
          <ShieldQuestion size={13} strokeWidth={1.75} />
          Waiting for you in the conversation
        </p>
      ) : null}

      {failed && agent.error ? (
        <Quote label="Error" tone="error">
          {agent.error}
        </Quote>
      ) : null}
      {agent.todos.length > 0 ? (
        <Plan
          key={agent.id}
          items={agent.todos}
          working={agent.state === "running"}
          explanation={agent.todosNote}
        >
          {agent.lastMessage ? (
            <Quote markdown={agent.lastMessage} accent>
              {plainExcerpt(agent.lastMessage)}
            </Quote>
          ) : null}
        </Plan>
      ) : agent.lastMessage ? (
        <Quote label="Latest message" markdown={agent.lastMessage}>
          {plainExcerpt(agent.lastMessage)}
        </Quote>
      ) : null}

      {/* An ended lead resumes from the message box; an ended child still offers a quick jump back to the lead. */}
      {ended && onBackToLead === undefined ? null : (
        <div className="-mx-3 flex flex-wrap items-center gap-1 border-t border-line-subtle px-1.5 pt-2 max-md:-mx-4 max-md:px-2">
          {onBackToLead ? (
            <Button onClick={onBackToLead} className={`${actionButton} ${quietAction}`}>
              <ArrowLeft size={13} strokeWidth={1.75} />
              Back to lead
            </Button>
          ) : null}
          {!ended && plan.message ? (
            <Button onClick={() => actions.onMessageLead?.()} className={`${actionButton} ${quietAction}`}>
              <MessageSquareText size={13} strokeWidth={1.75} />
              Message
            </Button>
          ) : null}
          {!ended && plan.interrupt === "enabled" ? (
            <Button
              onClick={() => actions.onInterrupt?.(agent.id)}
              className={`${actionButton} ${quietAction}`}
            >
              <Pause size={13} strokeWidth={1.75} />
              Interrupt
            </Button>
          ) : null}
          {!ended && plan.stop ? (
            <Button
              onClick={() => setConfirmingStop(true)}
              className={`${actionButton} ml-auto text-fg-secondary hover:bg-error/10 hover:text-error-text`}
            >
              <CircleStop size={13} strokeWidth={1.75} />
              Stop
            </Button>
          ) : null}
          <StopAgentDialog
            agent={agent}
            open={confirmingStop}
            onOpenChange={setConfirmingStop}
            onConfirm={() => actions.onStop?.(agent.id)}
          />
        </div>
      )}
    </section>
  );
}

/**
 * Words of the agent's, four lines of them; what doesn't fit opens in place. A message folds back
 * to plain text, an expanded one reads as the agent wrote it.
 */
function Quote({
  label,
  tone = "default",
  accent = false,
  markdown,
  children,
}: {
  /** Absent where the quote's place already says whose words they are, as under a plan step. */
  label?: string;
  tone?: "default" | "error";
  /** Marks the words as the step in progress's, in the running colour. */
  accent?: boolean;
  /** The message as written, shown in full once expanded. */
  markdown?: string;
  children: string;
}) {
  const [open, setOpen] = useState(false);
  const [clipped, setClipped] = useState(false);
  const color = tone === "error" ? "text-error-text" : "text-fg-secondary";
  const rule =
    tone === "error"
      ? "border-l border-error/40"
      : accent
        ? "border-l-2 border-running/55"
        : "border-l border-line-strong";
  return (
    <div className="flex flex-col gap-1">
      {label === undefined ? null : (
        <span className="text-caption text-fg-tertiary max-md:text-[12px]">{label}</span>
      )}
      <div className={`pl-2.5 ${rule} ${color}`}>
        {open ? (
          markdown !== undefined ? (
            <Markdown text={markdown} streaming={false} compact />
          ) : (
            <p className="text-meta leading-relaxed break-words whitespace-pre-wrap select-text max-md:text-[14px]">
              {children}
            </p>
          )
        ) : (
          <p
            ref={(element) => {
              if (element) setClipped(element.scrollHeight > element.clientHeight + 1);
            }}
            className="line-clamp-4 text-meta leading-relaxed break-words select-text max-md:text-[14px]"
          >
            {children}
          </p>
        )}
        {clipped || open ? (
          <button
            type="button"
            onClick={() => setOpen(!open)}
            className="mt-1 -ml-0.5 rounded px-0.5 text-meta text-fg-tertiary transition-colors hover:text-fg-primary max-md:py-1.5 max-md:text-[13px]"
          >
            {open ? "Show less" : "Show more"}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Usage across the thread: the cost at a glance, each provider's share when asked for. */
function ThreadUsage({ agents }: { agents: ReadonlyArray<AgentSummary> }) {
  const { providers, total, partial } = threadUsage(agents);
  if (providers.length === 0) return null;
  return (
    <section className="border-t border-line-subtle px-3 py-2 max-md:px-4" aria-label="Thread usage">
      <Disclosure
        summary="Thread usage"
        hint={total > 0 ? `${usd(total)}${partial ? "+" : ""}` : "No cost reported"}
      >
        <div className="flex flex-col gap-1.5">
          {providers.map(({ provider, inputTokens, outputTokens, costUsd }) => (
            <div key={provider} className="flex items-center gap-2 text-meta max-md:text-[14px]">
              <ProviderLogo provider={provider} size={12} />
              <span className="text-fg-secondary">{providerName[provider]}</span>
              <span className="ml-auto text-fg-tertiary tabular-nums">
                {compactTokens(inputTokens)} in · {compactTokens(outputTokens)} out
              </span>
              <span className="w-12 text-right text-fg-secondary tabular-nums">
                {costUsd === undefined ? <span className="text-fg-tertiary">-</span> : usd(costUsd)}
              </span>
            </div>
          ))}
          {providers.length > 1 ? (
            <div className="flex items-center gap-2 border-t border-line-subtle pt-1.5 text-meta max-md:text-[14px]">
              <span className="text-fg-primary">Total</span>
              <span className="ml-auto text-fg-tertiary tabular-nums">
                {compactTokens(providers.reduce((sum, each) => sum + each.inputTokens, 0))} in ·{" "}
                {compactTokens(providers.reduce((sum, each) => sum + each.outputTokens, 0))} out
              </span>
              <span className="w-12 text-right text-fg-primary tabular-nums">
                {total > 0 ? usd(total) : <span className="text-fg-tertiary">-</span>}
              </span>
            </div>
          ) : null}
          {partial ? (
            <p className="text-caption text-fg-tertiary max-md:text-[12px]">
              A dash means that harness reports no cost, so the total leaves it out.
            </p>
          ) : null}
        </div>
      </Disclosure>
    </section>
  );
}
