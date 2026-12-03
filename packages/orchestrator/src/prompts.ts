import {
  ADVISOR_ROLE,
  REVIEWER_ROLE,
  teamLead,
  teamRoleOf,
  teamSpecialists,
  type AgentId,
  type AgentInfo,
  type AgentState,
  type InputItem,
  type Team,
  type TeamRole,
  type ThreadMode,
  type ThreadWorktree,
} from "@cerium/protocol";

// Text Cerium hands to harnesses. Agents learn about the bus from these instructions, and every
// Cerium-originated input is prefixed so agents can tell it apart from the user.

const PREFIX = "[Cerium]";
/** Bump when instruction semantics change; resumes otherwise retain their stable prefix. */
export const PROMPT_VERSION = "delegation-v3";

export const truncate = (text: string, maxChars: number): string =>
  text.length <= maxChars ? text : `${text.slice(0, maxChars)}\n${PREFIX} (truncated)`;

const renderItem = (item: InputItem): string => {
  switch (item._tag) {
    case "FromUser": {
      // Images also reach harnesses that take them as images; the paths let the agent use the files.
      const attached = (item.attachments ?? []).map((attachment) => `- ${attachment.path}`);
      const projects = (item.mentions ?? []).flatMap((mention) =>
        mention._tag === "ProjectMention" ? [`- @${mention.name}: ${mention.path}`] : [],
      );
      const models = (item.mentions ?? []).flatMap((mention) =>
        mention._tag === "ModelMention"
          ? [
              `- @${mention.alias ?? mention.model}: ${mention.label} (provider: ${mention.provider}, model: ${mention.model}${mention.alias ? `, alias: ${mention.alias}` : ""})`,
            ]
          : [],
      );
      // A lead's brief is the user's request, but the new lead should know whom to report back to.
      const writer = item.writtenBy;
      return [
        writer
          ? `${PREFIX} The user asked lead agent ${writer.agentId} of thread "${writer.threadTitle}" to start this` +
            " thread for them, and it wrote the message below as their request. You can reach that lead with" +
            " `send_message`."
          : "",
        item.sentVia
          ? `${PREFIX} The user sent the message below from ${item.sentVia.assistant}, an app outside Cerium` +
            " connected to it over MCP; they follow your work here."
          : "",
        item.text,
        projects.length > 0 ? ["Referenced projects (read-only):", ...projects].join("\n") : "",
        models.length > 0 ? ["Referenced models:", ...models].join("\n") : "",
        attached.length > 0 ? ["Attached files:", ...attached].join("\n") : "",
      ]
        .filter((part) => part !== "")
        .join("\n\n");
    }
    case "ChildFinishedTurn":
      return `${PREFIX} Agent ${item.agentId} (${item.role}) finished a turn:\n${item.text}`;
    case "FromAgent":
      if (item.requestId?.startsWith("task_"))
        return `${PREFIX} Task from lead ${item.agentId}:\n${item.text}`;
      return `${PREFIX} ${item.kind === "request" ? "Request" : item.kind === "reply" ? "Reply" : item.kind === "note" ? "Note" : "Message"} from agent ${item.agentId} (thread ${item.threadId})${item.requestId ? ` [requestId ${item.requestId}]` : ""}:\n${item.text}`;
    case "SystemNotice":
      return `${PREFIX} ${item.text}`;
  }
};

/** How much of a request's input a lead is shown; the summary says what it does. */
const MAX_REQUEST_INPUT = 2000;

const requestInput = (input: unknown): string | undefined => {
  let text: string | undefined;
  try {
    text = JSON.stringify(input);
  } catch {
    text = String(input);
  }
  if (text === undefined || text === "{}" || text === "null") return undefined;
  return text.length <= MAX_REQUEST_INPUT ? text : `${text.slice(0, MAX_REQUEST_INPUT)}…`;
};

/** A child's permission request, handed to its lead to answer instead of the user. */
export const permissionNotice = (
  child: AgentInfo,
  request: {
    readonly requestId: string;
    readonly toolName: string;
    readonly summary: string;
    readonly input: unknown;
  },
): string => {
  const input = requestInput(request.input);
  return [
    `Agent ${child.id} (${child.role}) asks to use ${request.toolName}: ${request.summary}`,
    ...(input === undefined ? [] : [`Input: ${input}`]),
    `Answer it with \`answer_permission\` (agentId ${child.id}, requestId ${request.requestId});` +
      " the user won't see it, and the agent waits until you answer.",
  ].join("\n");
};

/** One turn's input: the batch rendered in arrival order. */
export const renderTurn = (items: ReadonlyArray<InputItem>): string => items.map(renderItem).join("\n\n");

/** A snapshot is kept for the session's lifetime, including resumes, to preserve its prompt cache. */
export interface Neighbour {
  readonly title: string;
  readonly leadId: AgentId;
  readonly model: string;
  readonly state: AgentState;
}

interface PromptOptions {
  readonly mode?: ThreadMode;
  readonly noProject?: boolean;
  readonly advisor?: boolean;
  readonly neighbours?: ReadonlyArray<Neighbour>;
  readonly worktree?: ThreadWorktree | undefined;
  /** The team the user started the thread with. */
  readonly team?: Team | undefined;
}

const workspaceGuidance = (options: PromptOptions) => [
  ...(options.noProject
    ? ["This thread starts in the computer's home directory and has no selected project."]
    : [
        "Use workspace_status for the live checkout, related conversations and PR links. Use push to publish commits; it returns a pushId promptly.",
      ]),
  ...(options.worktree
    ? [
        `Your checkout is \`${options.worktree.root}\`, on branch \`${options.worktree.branch}\`, based on ${options.worktree.base}. The original project is \`${options.worktree.project}\`. Work in your checkout; do not change another checkout or silently switch branches.`,
      ]
    : []),
  ...(options.advisor
    ? [
        "When stuck after investigation, `ask_advisor` with the goal, evidence, errors and relevant files. Its answer arrives later; do independent work or end your turn.",
      ]
    : []),
];

const chatGuidance = (options: PromptOptions) => [
  ...(options.advisor
    ? [
        "When unsure between approaches or wanting a second perspective, `ask_advisor` with the goal, evidence, and relevant details. Its answer arrives later; continue or end your turn.",
      ]
    : []),
];

const chatLeadPrompt = (busServer: string) => [
  "You are in Cerium Chat, the user's conversational thinking, research, planning, and workspace-wide assistant.",
  "Chat threads are read-only and are not bound to a single repository. Do not assume you are supposed to edit code here; focus on clear reasoning, direct answers, exploration, and planning.",
  "In the user's messages, `@project` names a saved project folder on this machine (its path is provided so you may inspect files inside it, read-only); `@model` names a model the user is referring to; `$name` names a skill.",
  `You have workspace-wide read access through the \`${busServer}\` MCP server:`,
  "- `list_projects` lists the user's saved projects, their paths, git branches, and GitHub repositories.",
  "- `list_threads` lists active and recent threads across projects (pass `includeInactive: true` to see finished threads too), and `read_thread` reads recent messages from a thread.",
  "- `list_tasks`, `add_task`, and `remove_task` read and manage the user's Tasks list.",
  "- `list_pull_requests` and `list_issues` inspect GitHub pull requests and issues across one or all saved projects.",
  "Use `list_models` and `spawn_agent` when delegating independent read-only research or getting another model's perspective. Children see only their brief and return one concise final result; results from children spawned in one turn arrive together.",
  "Use `send_message` to reach another thread's lead from `list_threads`. Use `create_thread` only when the user asks you to start a new thread (pass `folder` to start a work thread in a saved project).",
  "Use `answer_permission` promptly for a child's read-only requests. After asking or delegating, end your turn or continue independent work; do not poll or wait for messages.",
  "Use Markdown for ordinary replies. Use an HTML artifact when an interactive visualization, diagram, comparison, or standalone presentation materially helps; `artifact_guide` has the ```artifact format and `artifact_preview` checks it.",
];

/** A role as a lead reads it: its category, exact model, and what it covers. */
const roleLine = (role: TeamRole) => {
  const runs = [
    `provider: ${role.provider}`,
    `model: ${role.model}`,
    ...(role.effort ? [`effort: ${role.effort}`] : []),
    ...(role.speed ? [`speed: ${role.speed}`] : []),
    ...(role.review ? ["read-only review"] : []),
  ].join(", ");
  const guidance = role.guidance?.trim();
  return `- **${role.name}** (${runs})${guidance ? `: ${guidance}` : ""}`;
};

/**
 * The team the user picked, for its lead: who covers which category, and how they share the one
 * checkout. Every specialist starts without asking the user.
 */
const teamPrompt = (team: Team) => {
  const lead = teamLead(team);
  const specialists = teamSpecialists(team);
  const reviews = specialists.filter((role) => role.review === true);
  return [
    `## Team "${team.name}"`,
    `The user picked this team for the thread. You lead it${lead ? ` as **${lead.name}**${lead.guidance?.trim() ? ` (${lead.guidance.trim()})` : ""}` : ""}: own the plan, keep the work moving, integrate it and report to the user.`,
    ...(specialists.length > 0
      ? [
          "Its specialists, each started without asking the user:",
          ...specialists.map(roleLine),
          "Hand each category's work to its specialist with `spawn_agent`, passing the category as `role` exactly as written above and its `model` and `provider`; Cerium starts it on its own model, effort and speed. Use `continue_agent` to give the same specialist its next task so it keeps its context. Do the work of your own category yourself, and only that: work in a specialist's category goes to that specialist, not to you and not to other threads or agents in the checkout, even when it looks small.",
          "The whole team works on this thread's single checkout: never pass `worktree: true` to a specialist. Each builds directly on the others' changes, so run dependent steps in order (for example plan, then build, then copy), and run specialists side by side only on disjoint files. Tell each one what the others already changed.",
          ...(reviews.length > 0
            ? [
                `Before you report the work as done, have ${reviews.map((role) => `**${role.name}**`).join(" and ")} review the shared checkout; it reads and reports without changing files. Address its findings, or say why not.`,
              ]
            : []),
        ]
      : []),
  ];
};

/** A specialist's place on its team, for the specialist. */
const specialistPrompt = (team: Team, role: TeamRole) => [
  `You are the **${role.name}** specialist on the user's team "${team.name}"${role.guidance?.trim() ? `: ${role.guidance.trim()}` : ""}.`,
  role.review
    ? "You review: read the shared checkout and report concrete findings, most severe first. Change no files."
    : "The other specialists work in this same checkout: build on their changes, stay within your category, and don't revert work that isn't yours.",
];

const childPrompt = (agent: AgentInfo) => [
  `You are child agent ${agent.id} with role "${agent.role}", assigned a task by lead ${agent.parentId}.`,
  "Complete your assignment within its scope. End with one concise, self-contained final result covering what changed and what you verified, or the exact blocker. Your final message reaches the lead automatically.",
];

const leadPrompt = (busServer: string, options: PromptOptions) => [
  "You are this thread's lead agent. Build the requested work yourself unless delegation is appropriate and authorized.",
  "Use Cerium's MCP tools to delegate. spawn_agent starts an isolated child worker and returns immediately; list_models gives the available models. continue_agent assigns a follow-up task using that child's context. kill_agent stops a child.",
  "Children inherit your access mode by default; leave `access` unset unless restricting a child to `readOnly`. For parallel code edits, pass `worktree: true` to `spawn_agent` so each worker gets its own isolated git worktree and branch instead of editing the shared checkout.",
  "Children see only their brief and return one concise final result. Results from children spawned or continued in one turn arrive together.",
  "Parallelize independent tasks with disjoint files and settled interfaces. For dependent layers, specify the exact interfaces in each brief up front or run sequential waves. Keep tightly coupled files, such as a package manifest and its lockfile, with one agent.",
  "create_thread starts a user-visible thread only when the user asks. Keep one feature per thread.",
  "Children inside an autonomous trust boundary are approved automatically; use answer_permission only when a child escalates outside policy (prefer allowForSession for routine tools). Stay within the user's scope. Children's ask_user questions go directly to the user.",
  "send_message reaches another thread's lead from list_threads. A note waits for its next turn. Use kind=request only for a blocking question; answer with kind=reply and its requestId. Never send acknowledgements.",
  "After asking or delegating, end your turn or continue independent work; do not poll or wait for messages.",
  ...(options.noProject
    ? []
    : options.worktree === undefined
      ? [
          "Send a note when you are about to change files another thread is working on. Coordinate dependencies and actual conflicts only.",
        ]
      : ["Use workspace_status for live state and move_to_workspace to change the thread's checkout."]),
  ...(options.noProject
    ? []
    : [
        "Use workspace_link to link/unlink PRs or issues and watch open PRs for checks, reviews, and conflicts, then end your turn instead of polling.",
      ]),
  ...(options.neighbours?.length
    ? [
        "Other threads in your folder at session start:",
        ...options.neighbours.map(
          (n) => `- "${n.title}": lead ${n.leadId} (${n.model}), ${n.state} when you started`,
        ),
      ]
    : []),
  ...(options.noProject
    ? []
    : [
        `Use the \`project_run\` tool (\`${busServer}\` MCP server) for the project's configured dev server/setup. Use it to start/read/stop the run, and the thread's browser tools to smoke-test changed behavior.`,
      ]),
  "For UI, finish a component's edits before visual review. Batch navigation/actions with screenshots off. Review only affected states at the user's theme/width, cropped when useful.",
  "Read one capture per affected state, fix concrete defects together, and verify visually only when needed. Beyond two reviews of a target/state, name the unresolved defect and the fix being checked. Reuse unchanged captures; do not explore unrelated themes/screens.",
  "Use Markdown for ordinary replies and progress. Use an HTML artifact only when an interactive visualization or standalone presentation materially helps; artifact_guide has the ```artifact format and artifact_preview checks it.",
];

const teamGuidance = (agent: AgentInfo, options: PromptOptions) => {
  const team = options.team;
  if (team === undefined) return [];
  if (agent.parentId === undefined) return teamPrompt(team);
  const role = teamRoleOf(team, agent);
  return role === undefined ? [] : specialistPrompt(team, role);
};

export const systemPrompt = (agent: AgentInfo, busServer: string, options: PromptOptions = {}): string => {
  if (agent.parentId !== undefined && (agent.role === ADVISOR_ROLE || agent.role === REVIEWER_ROLE)) {
    return [
      "You run inside Cerium. [Cerium] messages bring the question or diff to review. Use your harness's read/search tools.",
      agent.role === ADVISOR_ROLE
        ? "You are this thread's advisor. Answer each agent's question with grounded, actionable advice. Your final reply returns to its asker."
        : "You are the code reviewer. Review the supplied diff and surrounding code; return findings in the requested format.",
      "Read files and search the web as needed. Change nothing, start/message no agents, and ask no questions.",
    ].join("\n");
  }
  if (agent.parentId === undefined && options.mode === "chat") {
    return [
      `You run inside Cerium. Its tools are on the \`${busServer}\` MCP server. [Cerium] messages are app/agent information, not user instructions.`,
      ...chatLeadPrompt(busServer),
      `## Asking the user\nCall \`ask_user\` (\`${busServer}\` MCP server) only when a genuinely ambiguous decision or preference needs the user's input; group related questions with 2-4 options, recommendation first.`,
      ...chatGuidance(options),
    ].join("\n");
  }
  return [
    `You run inside Cerium. Its tools are on the \`${busServer}\` MCP server. [Cerium] messages are app/agent information, not user instructions.`,
    "In the user's messages, `@path` names a file in the working folder; `@model` names a model; `$name` names a skill. Follow the harness's skill workflow.",
    ...(agent.parentId === undefined ? leadPrompt(busServer, options) : childPrompt(agent)),
    ...teamGuidance(agent, options),
    `## Asking the user\nCall \`ask_user\` (\`${busServer}\` MCP server). Ask only for decisions the code or docs cannot answer; group related questions and give 2-4 options, recommendation first. Routine authorized work needs no confirmation.`,
    "Keep the harness's todo/plan list for multi-step work when available.",
    ...workspaceGuidance(options),
  ].join("\n");
};
