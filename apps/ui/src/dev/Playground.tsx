import type { AgentEvent, EventId } from "@cerium/protocol";
import { RegistryContext, RegistryProvider } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useContext, useEffect, useState } from "react";

import { followupEventAtom } from "../backend/atoms.ts";
import { checkoutsAtom } from "../backend/projects.ts";
import { ThreadLog } from "../backend/threadLog.ts";
import { Inspector } from "../features/agents/Inspector.tsx";
import { Composer } from "../features/composer/Composer.tsx";
import { CheckoutChooser } from "../features/git/CheckoutChooser.tsx";
import { useTheme } from "../features/settings/theme.ts";
import { IncrementalTranscript } from "../features/transcript/model.ts";
import { Transcript } from "../features/transcript/Transcript.tsx";
import { agentsFixture, diagrams, explanation, leadFixture, transcriptFixture } from "./transcriptFixture.ts";
import { paneClass } from "../components/ui/Pane.tsx";
import { ThreadTeamContext } from "../features/teams/teams.ts";
import { teamAgentsFixture, teamEvents, teamFixture, teamLeadFixture } from "./teamFixture.ts";
import { InboxFixture } from "./inboxFixture.tsx";

// The transcript on its own, drawn from the fixture, for building and screenshotting its components
// without running an agent: `?playground` in the dev server. `&working` approves the waiting push and
// leaves it running; `&diagrams` swaps the explaining reply for one with a diagram and math; `&stream` replays the explaining reply as it would stream in, and `&at=<n>`
// holds it at its nth character.
// &agents shows the agents panel with the fixture's team.
// &inbox shows the inbox's cards in every state, with what each says of its thread.
// &team shows a role-based team at work: its transcript, message box and agents panel.
// &history=5000 starts with a long settled log; &grow=300 appends completed turns to it.
// &paged=40 serves earlier synthetic turns in pages as you scroll up (&delay=<ms>, &fail=1).
// &turn-end replays a turn completing and reporting its changed files. &followup=<ms> adds a stub reply.
// &turn-start runs a scripted response when the composer sends. &fast skips the visible wait.

const last = transcriptFixture.at(-1)!;

const after = (sequence: number, payload: AgentEvent["payload"]): AgentEvent => ({
  ...last,
  id: `stream:${sequence}` as EventId,
  sequence: last.sequence + sequence,
  at: last.at + sequence,
  payload,
});

const approved = after(1, { _tag: "PermissionResolved", requestId: "c11", decision: "allow", scope: "once" });

/** The explaining reply, streamed in again as a new turn, a few characters every frame. */
const streamed = (reply: string, characters: number): ReadonlyArray<AgentEvent> => {
  return [
    approved,
    after(2, {
      _tag: "ToolCallCompleted",
      callId: "c11",
      output: "branch 'fix/session-race' set up",
      isError: false,
    }),
    after(3, { _tag: "MessageDelta", messageId: "stream", text: reply.slice(0, characters), offset: 0 }),
    ...(characters >= reply.length
      ? [after(4, { _tag: "MessageCompleted", messageId: "stream", text: reply })]
      : []),
  ];
};

const sameModel = (a: string, b: string) => a === b;
// Keep the changing input explicit for the React Compiler's cached reads.
const updateLog = (log: ThreadLog, events: ReadonlyArray<AgentEvent>) => {
  log.add(events);
  return log.state();
};
const syntheticTurn = (n: number, base: number, at: number): ReadonlyArray<AgentEvent> => [
  {
    ...last,
    id: `synthetic:input:${n}` as EventId,
    sequence: base,
    at,
    payload: {
      _tag: "TurnInput",
      items: [{ _tag: "FromUser", id: `synthetic:user:${n}`, text: `Synthetic prompt ${n}` }],
    },
  },
  {
    ...last,
    id: `synthetic:reply:${n}` as EventId,
    sequence: base + 1,
    at: at + 1,
    payload: { _tag: "MessageCompleted", messageId: `synthetic:${n}`, text: `Settled answer ${n}.` },
  },
  {
    ...last,
    id: `synthetic:end:${n}` as EventId,
    sequence: base + 2,
    at: at + 2,
    payload: { _tag: "TurnCompleted", stopReason: "completed" },
  },
];

export function Playground() {
  // The colour scheme the page sees, so `bun run ui --light` shows the light theme.
  useTheme("system");
  const search = new URLSearchParams(location.search);
  if (search.has("agents")) return <AgentsFixture />;
  if (search.has("inbox")) return <InboxFixture />;
  if (search.has("checkout")) return <CheckoutFixture />;
  if (search.has("team")) return <TeamFixture />;
  if (search.has("turn-start")) return <TurnStartFixture wait={search.has("fast") ? 100 : 950} />;
  if (search.has("turn-end")) {
    const followup = search.get("followup");
    return followup === null ? <TurnEndFixture /> : <FollowupFixture delay={Number(followup)} />;
  }
  return <TranscriptFixture search={search} />;
}

/** The checkout chooser's list and new-worktree form, with a managed worktree among the checkouts. */
function CheckoutFixture() {
  const checkouts = [
    {
      id: "project",
      path: "/project",
      branch: "main",
      head: "1111111",
      detached: false,
      threads: [],
    },
    {
      id: "managed",
      path: "/home/me/.cerium/worktrees/project/i-don-t-like-how-we-name-our",
      branch: "cerium/automatic-worktree-names",
      head: "2222222",
      detached: false,
      managed: true,
      threads: [{ id: "thread-1", title: "Automatic worktree names", active: true }],
    },
    {
      id: "plain",
      path: "/checkouts/project-login",
      branch: "feature/login",
      head: "3333333",
      detached: false,
      threads: [],
    },
  ];
  return (
    <div className="grid h-full place-items-center bg-surface-window p-6">
      <div className="flex max-h-[26rem] w-[22rem] flex-col overflow-hidden rounded-xl border border-line-subtle bg-surface-overlay text-fg-primary shadow-overlay backdrop-blur-lg">
        <RegistryProvider initialValues={[[checkoutsAtom("/project"), AsyncResult.success(checkouts)]]}>
          <CheckoutChooser
            root="/project"
            branch="main"
            local={{ selected: false }}
            except={["/project"]}
            confirmLabel="Use this worktree"
            onPick={() => undefined}
          />
        </RegistryProvider>
      </div>
    </div>
  );
}

/** The agents panel on the fixture's team, the lead picked until another is. */
function AgentsFixture() {
  const [selected, setSelected] = useState<string>();
  return (
    <div className="flex h-full justify-end bg-surface-window p-1.5">
      <aside className={`w-[340px] overflow-hidden ${paneClass}`}>
        <Inspector
          agents={agentsFixture}
          selectedId={selected}
          onSelect={setSelected}
          onClose={() => undefined}
        />
      </aside>
    </div>
  );
}

/** A team's thread: Planning leads, and its roles show by their badges in each place agents are named. */
function TeamFixture() {
  const [selected, setSelected] = useState<string>("agt_design");
  const [height, setHeight] = useState(0);
  const [log] = useState(() => {
    const log = new ThreadLog();
    log.add(teamEvents);
    return log;
  });
  const [projection] = useState(() => new IncrementalTranscript());
  const agent = log.state().agents.get(teamEvents[0]!.agentId)!;
  const transcript = projection.project(agent.events, agent.generation, sameModel);
  const stateOf = (id: string) => {
    const state = teamAgentsFixture.find((each) => each.id === id)?.state;
    return state === "running" ? "running" : state === "queued" ? "running" : "idle";
  };
  return (
    <ThreadTeamContext value={teamFixture}>
      <div className="flex h-full gap-1.5 bg-surface-window p-1.5">
        <div className={`relative min-w-0 flex-1 overflow-hidden ${paneClass}`}>
          <Transcript
            blocks={transcript.blocks}
            queued={transcript.queued}
            live={agent.live}
            agent={{ provider: teamLeadFixture.provider }}
            folder="~/work/acme-web"
            activity="running"
            bottomInset={height}
            childState={stateOf}
            childAgent={(id) => teamAgentsFixture.find((each) => each.id === id)}
            agentActions={{}}
          />
          <Composer
            target={{ kind: "thread", ...teamLeadFixture, modelId: "fable" }}
            draftKey="fixture-team"
            running
            onHeight={setHeight}
            onSend={async () => true}
            onStop={() => undefined}
          />
        </div>
        <aside className={`w-[340px] shrink-0 overflow-hidden ${paneClass}`}>
          <Inspector
            agents={teamAgentsFixture}
            selectedId={selected}
            onSelect={setSelected}
            onClose={() => undefined}
          />
        </aside>
      </div>
    </ThreadTeamContext>
  );
}

const appendStartEvent = (payload: AgentEvent["payload"]) => (events: ReadonlyArray<AgentEvent>) => [
  ...events,
  { ...after(events.length + 1, payload), at: Date.now() },
];

function TurnStartFixture({ wait }: { wait: number }) {
  const [events, setEvents] = useState<ReadonlyArray<AgentEvent>>([]);
  const [phase, setPhase] = useState<"idle" | "waiting" | "tool" | "thought">("idle");
  const [height, setHeight] = useState(0);
  const [log] = useState(() => new ThreadLog());
  const [projection] = useState(() => new IncrementalTranscript());
  const agent = updateLog(log, events).agents.get(last.agentId);
  const transcript = projection.project(agent?.events ?? [], agent?.generation ?? 0, sameModel);
  const running = phase !== "idle";
  useEffect(() => {
    if (phase !== "waiting" && phase !== "tool") return;
    const timer = setTimeout(
      () => {
        if (phase === "waiting") {
          setEvents(
            appendStartEvent({
              _tag: "ToolCallStarted",
              callId: `fixture-read:${events.length}`,
              toolName: "Read",
              input: { file_path: "src/auth/session.ts" },
            }),
          );
          setPhase("tool");
        } else {
          setEvents(
            appendStartEvent({
              _tag: "ReasoningDelta",
              messageId: `fixture-thought:${events.length}`,
              text: "I’m tracing where the session cookie is written.",
            }),
          );
          setPhase("thought");
        }
      },
      phase === "waiting" ? wait : 900,
    );
    return () => clearTimeout(timer);
  }, [events.length, phase, wait]);
  return (
    <div className="relative h-full bg-surface-pane">
      <Transcript
        blocks={transcript.blocks}
        queued={transcript.queued}
        live={agent?.live ?? new Map()}
        agent={leadFixture}
        activity={running ? "running" : "idle"}
        bottomInset={height}
        childState={() => "idle"}
        childAgent={() => undefined}
        agentActions={{}}
      />
      <Composer
        target={{ kind: "thread", ...leadFixture, modelId: leadFixture.model }}
        draftKey="fixture-turn-start"
        running={running}
        onHeight={setHeight}
        onSend={async ({ text }) => {
          setEvents(appendStartEvent({ _tag: "TurnInput", items: [{ _tag: "FromUser", text }] }));
          setPhase("waiting");
          return true;
        }}
        onStop={() => {
          setEvents(appendStartEvent({ _tag: "TurnCompleted", stopReason: "interrupted" }));
          setPhase("idle");
        }}
      />
    </div>
  );
}

function TranscriptFixture({ search }: { search: URLSearchParams }) {
  const size = Math.max(0, Math.min(5000, Number(search.get("history") ?? 0)));
  const pagedTotal = Math.max(0, Math.min(500, Number(search.get("paged") ?? 0)));
  const pageDelay = Math.max(0, Number(search.get("delay") ?? 0));
  const pageFail = search.has("fail");
  const growth = Math.max(0, Math.min(500, Number(search.get("grow") ?? 0)));
  // `&at=600` holds the stream at its 600th character, for a screenshot of a reply mid-write.
  const held = search.has("at") ? Number(search.get("at")) : undefined;
  const streaming = growth === 0 && (search.has("stream") || search.has("diagrams") || held !== undefined);
  const fence = search.get("fence");
  const reply =
    fence === null
      ? search.has("diagrams")
        ? diagrams
        : explanation
      : `Large streaming fence.\n\n\`\`\`${fence}\n${"const value = 123;\n".repeat(10_000)}\`\`\`\n\nFinished.`;
  const [characters, setCharacters] = useState(held ?? (streaming ? 0 : reply.length));
  useEffect(() => {
    if (!streaming || held !== undefined) return;
    const timer = setInterval(() => setCharacters((count) => Math.min(reply.length, count + 9)), 40);
    return () => clearInterval(timer);
  }, [streaming, held, reply]);
  const [grown, setGrown] = useState(0);
  useEffect(() => {
    if (grown >= growth) return;
    const timer = setTimeout(() => setGrown(Math.min(growth, grown + 1)), 40);
    return () => clearTimeout(timer);
  }, [growth, grown]);
  const totalSynthetic = pagedTotal > 0 ? pagedTotal : size;
  const [pagedLoaded, setPagedLoaded] = useState(() =>
    pagedTotal > 0 ? Math.min(pagedTotal, 8) : totalSynthetic,
  );
  const [pageRevision, setPageRevision] = useState(0);
  const [loadError, setLoadError] = useState<string>();
  const [log] = useState(() => {
    const log = new ThreadLog();
    const initialStart = totalSynthetic - (pagedTotal > 0 ? Math.min(pagedTotal, 8) : totalSynthetic);
    for (let n = initialStart; n < totalSynthetic; n++)
      log.add(syntheticTurn(n, n * 3, transcriptFixture[0]!.at - (totalSynthetic - n) * 3));
    log.add(transcriptFixture.map((event) => ({ ...event, sequence: event.sequence + totalSynthetic * 3 })));
    return log;
  });
  const [projection] = useState(() => new IncrementalTranscript());
  const loadOlder = () => {
    const finish = () => {
      if (pageFail && pageRevision === 0) {
        setLoadError("Earlier messages couldn't load. Try again.");
        setPageRevision((rev) => rev + 1);
        return;
      }
      setLoadError(undefined);
      const nextLoaded = Math.min(pagedTotal, pagedLoaded + 10);
      for (let n = pagedTotal - nextLoaded; n < pagedTotal - pagedLoaded; n++)
        log.add(syntheticTurn(n, n * 3, transcriptFixture[0]!.at - (totalSynthetic - n) * 3));
      setPagedLoaded(nextLoaded);
      setPageRevision((rev) => rev + 1);
    };
    if (pageDelay > 0) window.setTimeout(finish, pageDelay);
    else finish();
  };
  const events = streaming
    ? streamed(reply, characters).map((event) => ({
        ...event,
        sequence: event.sequence + totalSynthetic * 3,
      }))
    : search.has("working")
      ? [{ ...approved, sequence: approved.sequence + totalSynthetic * 3 }]
      : [];
  for (let n = 0; n < grown; n++)
    events.push(
      ...syntheticTurn(
        totalSynthetic + n,
        totalSynthetic * 3 + last.sequence + 100 + n * 3,
        last.at + 100 + n * 3,
      ),
    );
  const baseHistory = updateLog(log, events);
  const history =
    pagedTotal > 0
      ? {
          ...baseHistory,
          more: pagedLoaded < pagedTotal,
          loadOlder,
          pageRevision,
          loadError,
        }
      : undefined;
  const agent = baseHistory.agents.get(last.agentId)!;
  const transcript = projection.project(agent.events, agent.generation, sameModel);
  return (
    <div className="h-full bg-surface-window p-1.5">
      <div className={`h-full overflow-hidden ${paneClass}`}>
        <Transcript
          blocks={transcript.blocks}
          queued={transcript.queued}
          live={agent.live}
          {...(history ? { history } : {})}
          agent={{ provider: leadFixture.provider }}
          folder="C:/work/acme-web"
          activity="running"
          childState={(id) => (id === "agt_scout1" ? "idle" : "running")}
          childAgent={(id) => agentsFixture.find((agent) => agent.id === id)}
          agentActions={{}}
          onAnswerPermission={() => undefined}
        />
      </div>
    </div>
  );
}

const turnEndAt = Date.now();
const turnEndInput = after(1, {
  _tag: "TurnInput",
  turnId: "fixture-turn-end",
  items: [{ _tag: "FromUser", text: "Fix the login race and rerun the auth tests." }],
});
const turnEndEvents = [
  after(20, { _tag: "UsageReported", inputTokens: 9870, outputTokens: 2204, costUsd: 0.091 }),
  after(21, { _tag: "TurnCompleted", stopReason: "completed" }),
  after(22, {
    _tag: "TurnFilesChanged",
    turnId: "fixture-turn-end",
    before: "snap1",
    after: "snap2",
    files: [
      { path: "src/auth/session.ts", change: "modified", added: 1, removed: 1, via: "edit" },
      { path: "src/auth/auth.spec.ts", change: "modified", added: 0, removed: 1, via: "edit" },
    ],
  }),
];

const fixtureFollowupEvent = followupEventAtom(last.agentId);

function FollowupFixture({ delay }: { delay: number }) {
  const [run, setRun] = useState(0);
  return (
    <RegistryProvider key={run} initialValues={[[fixtureFollowupEvent, AsyncResult.success(null)]]}>
      <TurnEndFixture followupDelay={delay} replay={() => setRun((run) => run + 1)} />
    </RegistryProvider>
  );
}

function TurnEndFixture({ followupDelay, replay }: { followupDelay?: number; replay?: () => void }) {
  const registry = useContext(RegistryContext);
  const [draftKey] = useState(() =>
    followupDelay === undefined ? "fixture-turn-end" : `fixture-followup:${crypto.randomUUID()}`,
  );
  const [log] = useState(() => {
    const log = new ThreadLog();
    for (let n = 0; n < 5; n++) log.add(syntheticTurn(n, n * 3, turnEndInput.at - (5 - n) * 3));
    const calls = transcriptFixture.filter(
      ({ payload }) =>
        (payload._tag === "ToolCallStarted" || payload._tag === "ToolCallCompleted") &&
        ["c6", "c7", "c8"].includes(payload.callId),
    );
    log.add(
      [
        turnEndInput,
        ...calls.map(({ payload }, index) => after(index + 2, payload)),
        after(10, {
          _tag: "MessageCompleted",
          messageId: "fixture-reply",
          text: "Fixed the login race by waiting for the session cookie write. All auth tests passed across 20 reruns.",
        }),
      ].map((event) => ({
        ...event,
        at: turnEndAt - 4_000 + (event.sequence - turnEndInput.sequence) * 400,
      })),
    );
    return log;
  });
  const [phase, setPhase] = useState(0);
  const [height, setHeight] = useState(0);
  const [projection] = useState(() => new IncrementalTranscript());
  const agent = updateLog(
    log,
    turnEndEvents.slice(0, phase).map((event) => ({ ...event, at: turnEndAt })),
  ).agents.get(last.agentId)!;
  const transcript = projection.project(agent.events, agent.generation, sameModel);
  useEffect(() => {
    if (phase !== 2) return;
    // Snapshots are reported separately, after the turn has already completed.
    const timer = setTimeout(() => setPhase(3), 40);
    return () => clearTimeout(timer);
  }, [phase]);
  return (
    <div className="relative h-full bg-surface-pane">
      <Transcript
        blocks={transcript.blocks}
        queued={transcript.queued}
        live={agent.live}
        agent={leadFixture}
        activity={phase === 0 ? "running" : "idle"}
        bottomInset={height}
        childState={() => "idle"}
        childAgent={() => undefined}
        agentActions={{}}
        turnFiles={{ open: () => undefined, revert: async () => false }}
      />
      <Composer
        target={{
          kind: "thread",
          ...leadFixture,
          modelId: leadFixture.model,
          ...(followupDelay === undefined
            ? {}
            : {
                followup: {
                  agentId: last.agentId,
                  ready: true,
                  suggest: async () => {
                    await new Promise((resolve) => setTimeout(resolve, followupDelay));
                    return "Check whether the logout flow has the same race.";
                  },
                },
              }),
        }}
        draftKey={draftKey}
        running={phase === 0}
        onHeight={setHeight}
        onSend={async () => false}
        onStop={() => undefined}
        takesFocus={false}
      />
      <button
        type="button"
        className="absolute top-4 right-4 rounded border border-line-subtle bg-surface-raised px-3 py-1 text-meta"
        onClick={() => {
          if (phase !== 0) {
            replay?.();
            return;
          }
          setPhase(2);
          if (followupDelay !== undefined) {
            registry
              .ensureNode(fixtureFollowupEvent)
              .setInitialValue(AsyncResult.success(turnEndEvents[1]!.sequence));
          }
        }}
        disabled={phase !== 0 && replay === undefined}
      >
        {phase !== 0 && replay ? "Replay fixture turn" : "Finish fixture turn"}
      </button>
    </div>
  );
}
