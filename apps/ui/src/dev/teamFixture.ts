import type { AgentEvent, AgentId, EventId, EventPayload, Team, ThreadId } from "@cerium/protocol";

import type { AgentSummary } from "../features/agents/model.ts";

// A team at work, for the playground's `?team`: the user's "Ship it" team builds a pricing page in one
// thread. Planning leads on Fable and hands Design, copy and the final review to their models, all in
// the thread's one checkout.

const threadId = "t-team" as ThreadId;
const leadId = "agt_team_lead" as AgentId;
let clock = Date.now() - 9 * 60_000;
let sequence = 0;

const event = (payload: EventPayload, after = 1_400): AgentEvent => {
  sequence++;
  clock += after;
  return { id: `${leadId}:${sequence}` as EventId, threadId, agentId: leadId, sequence, at: clock, payload };
};

export const teamFixture: Team = {
  id: "team-ship",
  name: "Ship it",
  lead: "role-plan",
  roles: [
    {
      id: "role-plan",
      name: "Planning",
      guidance: "Breaks the task into steps and settles interfaces first",
      provider: "claude",
      model: "fable",
    },
    {
      id: "role-design",
      name: "Design",
      guidance: "Layout, components and visual polish",
      provider: "claude",
      model: "opus",
    },
    {
      id: "role-copy",
      name: "Prose/Copywriting",
      guidance: "Product copy, empty states and docs",
      provider: "antigravity",
      model: "gemini-4-neon",
    },
    {
      id: "role-review",
      name: "Final Review",
      guidance: "Reviews the shared checkout before the lead reports back",
      provider: "codex",
      model: "gpt-6.2-astra",
      review: true,
    },
  ],
};

export const teamLeadFixture = { provider: "claude" as const, model: "Fable 5.2", effort: "high" as const };

const spawn = (
  callId: string,
  childId: string,
  role: string,
  provider: "claude" | "antigravity" | "codex",
  model: string,
  prompt: string,
  access: "acceptEdits" | "readOnly" = "acceptEdits",
): ReadonlyArray<AgentEvent> => [
  event({
    _tag: "ToolCallStarted",
    callId,
    toolName: "mcp__cerium__spawn_agent",
    input: { role, model, provider, prompt },
  }),
  event({
    _tag: "ToolCallCompleted",
    callId,
    output: { status: "spawned", agentId: childId },
    isError: false,
  }),
  event({ _tag: "AgentSpawned", childId: childId as AgentId, role, provider, model, access }),
];

export const teamEvents: ReadonlyArray<AgentEvent> = [
  event({ _tag: "SessionStarted", provider: "claude", providerSessionId: "s-team", model: "Fable 5.2" }),
  event({
    _tag: "TurnInput",
    items: [
      {
        _tag: "FromUser",
        text: "Build the new pricing page: three tiers, a comparison table and an FAQ. Keep it on brand.",
      },
    ],
  }),
  event(
    {
      _tag: "MessageCompleted",
      messageId: "tm1",
      text: "Plan: I'll settle the page's sections and the `PricingTier` shape, then Design builds the layout while Prose/Copywriting writes the tiers and FAQ. Final Review checks the checkout before I report back.",
    },
    5_200,
  ),
  ...spawn(
    "tc1",
    "agt_design",
    "Design",
    "claude",
    "Opus 5.5",
    "Build src/pages/Pricing.tsx from the plan: three tier cards, a comparison table, the FAQ accordion.",
  ),
  ...spawn(
    "tc2",
    "agt_copy",
    "Prose/Copywriting",
    "antigravity",
    "Gemini 4 Neon",
    "Write the tier names, taglines and the six FAQ answers in src/content/pricing.ts.",
  ),
  ...spawn(
    "tc3",
    "agt_review",
    "Final Review",
    "codex",
    "GPT 6.2 Astra",
    "Review the shared checkout: the pricing page and its copy. Report findings, most severe first.",
    "readOnly",
  ),
];

const base = {
  awaitingApproval: false,
  approvals: [],
  spawns: [],
  questions: [],
  background: [],
} as const;

export const teamAgentsFixture: ReadonlyArray<AgentSummary> = [
  {
    ...base,
    id: leadId,
    role: "lead",
    provider: "claude",
    model: "Fable 5.2",
    effort: "high",
    access: "acceptEdits",
    state: "running",
    usage: { inputTokens: 96_200, outputTokens: 7_400, costUsd: 0.38 },
    context: { tokens: 41_000, window: 1_000_000 },
    todos: [
      { text: "Plan the sections and tier shape", status: "completed" },
      { text: "Build and write the page", status: "inProgress", activeText: "Design and copy at work" },
      { text: "Final review", status: "pending" },
    ],
    lastMessage: "Design and copy are on it; Final Review checks once they finish.",
    startedAt: Date.now() - 9 * 60_000,
  },
  {
    ...base,
    id: "agt_design",
    parentId: leadId,
    role: "Design",
    provider: "claude",
    model: "Opus 5.5",
    effort: "high",
    access: "acceptEdits",
    state: "running",
    usage: { inputTokens: 52_300, outputTokens: 6_100, costUsd: 0.27 },
    context: { tokens: 52_300, window: 1_000_000 },
    todos: [
      { text: "Tier cards", status: "completed" },
      { text: "Comparison table", status: "inProgress", activeText: "Laying out the comparison table" },
    ],
    startedAt: Date.now() - 6 * 60_000,
  },
  {
    ...base,
    id: "agt_copy",
    parentId: leadId,
    role: "Prose/Copywriting",
    provider: "antigravity",
    model: "Gemini 4 Neon",
    access: "acceptEdits",
    state: "running",
    usage: { inputTokens: 18_900, outputTokens: 3_200 },
    context: { tokens: 18_900, window: 1_000_000 },
    todos: [{ text: "FAQ answers", status: "inProgress", activeText: "Writing the FAQ answers" }],
    startedAt: Date.now() - 6 * 60_000,
  },
  {
    ...base,
    id: "agt_review",
    parentId: leadId,
    role: "Final Review",
    provider: "codex",
    model: "GPT 6.2 Astra",
    access: "readOnly",
    state: "queued",
    usage: { inputTokens: 0, outputTokens: 0 },
    todos: [],
    startedAt: Date.now() - 60_000,
  },
];
