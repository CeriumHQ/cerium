import type { AgentId } from "@cerium/protocol";
import { HelperUsage } from "./helperUsage.ts";
import { MAX_THREAD_TITLE, TITLE_MODELS, type ModelChoice, type TitleSettings } from "@cerium/protocol";
import { Context, Effect, FileSystem, Layer, Option, Path } from "effect";

import { Adapters, Catalog, offeredModels, OrchestratorConfig } from "./services.ts";
import { UserSettings } from "./settings.ts";

// Naming threads. A new thread shows the first line of its first
// message straight away; a quick model then replaces it with a short title of what the thread is
// about, unless the user renamed it first.

/**
 * The whole system prompt where a harness lets Cerium replace its own, so it is short: every token
 * here is read before each title, and a title needs nothing more.
 */
export const TITLE_INSTRUCTIONS =
  "You title conversations. Reply with only a title of 2 to 6 words for the conversation the user's" +
  " message starts. Name its task or topic in sentence case, in the message's language, with the" +
  " message's own terms; never invent names, acronyms or details. No quotes, no final punctuation.";

/** How much of the message the model reads: a title needs its gist, and input is time. */
const MESSAGE_LIMIT = 2_000;

/** How long one model may take before the next is tried. */
const ATTEMPT_TIMEOUT = "30 seconds";

/**
 * The message as the model reads it, with the names of its attachments. It comes as something to
 * title, not to answer: a harness whose own prompt can't be replaced would otherwise get to work on it.
 */
export const titlePrompt = (text: string, attachments: ReadonlyArray<string>) =>
  [
    "Title the conversation this message starts. Don't answer it or act on it; reply with the title alone.",
    "",
    "<message>",
    text.length > MESSAGE_LIMIT ? `${text.slice(0, MESSAGE_LIMIT)}…` : text,
    ...(attachments.length > 0 ? [`(Attached: ${attachments.join(", ")})`] : []),
    "</message>",
  ].join("\n");

/**
 * The system prompt for a worktree's branch name. A thread's title names the conversation; a branch
 * names the change, so it gets its own short answer rather than a slug of the title.
 */
export const BRANCH_INSTRUCTIONS =
  "You name git branches. Reply with only a branch name of the form type/slug for the change the" +
  " user's message asks for. type is one of feat, fix, refactor, perf, docs, test, chore, ci." +
  " slug is 2 to 5 lowercase words joined by hyphens that name what changes, with the message's own" +
  " terms. Never name the workflow: no look, investigate, debug, bug, issue, open, pr, task or work." +
  " When the message doesn't say what changes, reply with none.";

/** The message as the branch model reads it. */
export const branchPrompt = (text: string, attachments: ReadonlyArray<string>) =>
  [
    "Name the branch for the change this message asks for. Don't answer it or act on it; reply with the branch name alone.",
    "",
    "<message>",
    text.length > MESSAGE_LIMIT ? `${text.slice(0, MESSAGE_LIMIT)}…` : text,
    ...(attachments.length > 0 ? [`(Attached: ${attachments.join(", ")})`] : []),
    "</message>",
  ].join("\n");

/** The kinds of change a branch's name may start with. */
const BRANCH_TYPES = new Set([
  "feat",
  "fix",
  "refactor",
  "perf",
  "docs",
  "test",
  "chore",
  "ci",
  "build",
  "style",
]);

/** Words that say how the work is done rather than what it changes; a slug of only these names nothing. */
const PROCESS_WORDS = new Set(
  (
    "a an and the this that it to of for in on with into then fix fixing fixed bug bugs issue issues problem" +
    " look looking investigate investigating debug debugging check checking open opening pr prs pull request" +
    " task work working changes change update updates stuff thing things some none"
  ).split(" "),
);

/** The longest a generated branch's slug may be. */
const MAX_BRANCH_SLUG = 40;

/**
 * The branch in a model's reply: `type/slug`, lowercase, at most five words, or `cerium/slug` when
 * no known type leads it. Undefined when nothing is left or the slug names only the workflow.
 */
export const cleanBranch = (reply: string): string | undefined => {
  const line = (reply.split(/\r?\n/).find((part) => part.trim() !== "") ?? "")
    .trim()
    .replace(/^["'`*]+|["'`*.]+$/gu, "")
    .replace(/^branch(?: name)?\**\s*[:：-]\s*/iu, "")
    .trim()
    .toLowerCase();
  const typed = /^([a-z]+)\/(.*)$/u.exec(line);
  const type = typed !== null && BRANCH_TYPES.has(typed[1]!) ? typed[1]! : "cerium";
  const rest = typed !== null && BRANCH_TYPES.has(typed[1]!) ? typed[2]! : line;
  const words = rest.replaceAll(/['’]/gu, "").match(/[a-z0-9]+/g) ?? [];
  if (words.every((word) => PROCESS_WORDS.has(word))) return undefined;
  let slug = "";
  for (const word of words.slice(0, 5)) {
    const next = slug === "" ? word : `${slug}-${word}`;
    if (next.length > MAX_BRANCH_SLUG) break;
    slug = next;
  }
  return slug === "" ? undefined : `${type}/${slug}`;
};

const QUOTES = /^["'“”‘’`*_]+|["'“”‘’`*_]+$/gu;
const FINAL_PUNCTUATION = /[\s.!?:;,。！？]+$/u;

/**
 * The title in a model's reply: its first line without a "Title:" label, markdown, quotes or final
 * punctuation, cut at a word to `MAX_THREAD_TITLE`. Undefined when nothing is left.
 */
export const cleanTitle = (reply: string): string | undefined => {
  const line = reply
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part !== "");
  const title = (line ?? "")
    .replace(/^#+\s*/u, "")
    .replace(/^\**title\**\s*[:：-]\s*/iu, "")
    .replace(FINAL_PUNCTUATION, "")
    .replace(QUOTES, "")
    .replace(FINAL_PUNCTUATION, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (title === "") return undefined;
  if (title.length <= MAX_THREAD_TITLE) return title;
  const cut = title.slice(0, MAX_THREAD_TITLE + 1);
  const space = cut.lastIndexOf(" ");
  return (space > MAX_THREAD_TITLE / 2 ? cut.slice(0, space) : title.slice(0, MAX_THREAD_TITLE)).trim();
};

const same = (a: ModelChoice, b: ModelChoice) => a.provider === b.provider && a.model === b.model;

/**
 * The models to ask, best first: the user's pick alone, or else each of `TITLE_MODELS` a harness
 * offers and then the thread's own lead, which is known to work.
 */
export const titleModels = (
  settings: TitleSettings,
  offered: (choice: ModelChoice) => boolean,
  lead: ModelChoice,
): ReadonlyArray<ModelChoice> => {
  if (settings.model !== undefined) return [settings.model];
  const preferred = TITLE_MODELS.filter(offered);
  return preferred.some((choice) => same(choice, lead)) ? preferred : [...preferred, lead];
};

/** What a thread's title is made from. */
export interface TitleInput {
  readonly agentId?: AgentId;
  readonly text: string;
  /** The names of the files the message carries. */
  readonly attachments: ReadonlyArray<string>;
  readonly lead: ModelChoice;
}

export class ThreadTitles extends Context.Service<
  ThreadTitles,
  {
    /** A title for a thread that starts with this message; none while titles are off or no model answers. */
    name(input: TitleInput): Effect.Effect<Option.Option<string>>;
    /** A branch name for the change the message asks for; none while titles are off or no model names one. */
    branch(input: TitleInput): Effect.Effect<Option.Option<string>>;
  }
>()("cerium/orchestrator/ThreadTitles") {
  static readonly layer = Layer.effect(
    ThreadTitles,
    Effect.gen(function* () {
      const adapters = yield* Adapters;
      const accounting = yield* HelperUsage;
      const catalog = yield* Catalog;
      const settings = yield* UserSettings;
      const config = yield* OrchestratorConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = config.titleDirectory ?? path.join(config.chatDirectory, ".titles");

      // The catalog keeps what the logged-in harnesses offer, so no harness is asked.
      const offered = (models: ReadonlyArray<ModelChoice>) => (choice: ModelChoice) =>
        models.some((model) => same(model, choice));

      const ask = (choice: ModelChoice, input: TitleInput, kind: "title" | "branch") =>
        Effect.fromNullishOr(adapters.get(choice.provider)).pipe(
          Effect.flatMap((adapter) =>
            adapter.complete({
              model: choice.model,
              instructions: kind === "title" ? TITLE_INSTRUCTIONS : BRANCH_INSTRUCTIONS,
              prompt: (kind === "title" ? titlePrompt : branchPrompt)(input.text, input.attachments),
              cwd,
              ...(input.agentId === undefined
                ? {}
                : { onUsage: accounting.track({ agentId: input.agentId, purpose: "title", ...choice }) }),
            }),
          ),
          Effect.timeout(ATTEMPT_TIMEOUT),
          Effect.map(kind === "title" ? cleanTitle : cleanBranch),
          Effect.tapCause((cause) =>
            Effect.logWarning(
              `Couldn't ${kind === "title" ? "title a thread" : "name a branch"} with ${choice.provider}/${choice.model}`,
              cause,
            ),
          ),
          Effect.orElseSucceed(() => undefined),
        );

      const first = Effect.fnUntraced(function* (input: TitleInput, kind: "title" | "branch") {
        const { titles, disabledProviders } = yield* settings.get;
        if (!titles.enabled) return Option.none<string>();
        const off = new Set(disabledProviders);
        yield* fs.makeDirectory(cwd, { recursive: true }).pipe(Effect.ignore);
        const models = yield* offeredModels(catalog);
        for (const choice of titleModels(titles, offered(models), input.lead)) {
          if (off.has(choice.provider)) continue;
          const answer = yield* ask(choice, input, kind);
          if (answer !== undefined) return Option.some(answer);
        }
        return Option.none<string>();
      });

      return ThreadTitles.of({
        name: Effect.fn("ThreadTitles.name")((input: TitleInput) => first(input, "title")),
        branch: Effect.fn("ThreadTitles.branch")((input: TitleInput) => first(input, "branch")),
      });
    }),
  ).pipe(Layer.provideMerge(HelperUsage.layer));
}
