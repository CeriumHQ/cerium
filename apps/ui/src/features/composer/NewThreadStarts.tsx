import { Button } from "@base-ui/react/button";
import { useAtomValue } from "@effect/atom-react";
import { CircleCheck, CircleX, TextQuote, type LucideIcon } from "lucide-react";

import { githubFeedAtom, githubFeedKey } from "../../backend/githubFeed.ts";
import type { FeedItem } from "../github/feed.ts";
import { listTasks, tasksAtom } from "../tasks/tasks.ts";
import { usePrompts } from "./prompts.ts";
import { startsFor, type Start } from "./starts.ts";

const icons: Record<Start["kind"], LucideIcon> = { task: CircleCheck, prompt: TextQuote, pull: CircleX };
const kindLabels: Record<Start["kind"], string> = {
  task: "Open task",
  prompt: "Saved prompt",
  pull: "Pull request with failing checks",
};

interface StartsProps {
  readonly mode: "work" | "chat";
  /** The project the new thread starts in, which the starts keep to. */
  readonly folder: string | undefined;
  /** The machine reads GitHub, so failing pull requests can be offered. */
  readonly github: boolean;
  /** Writes the start into the message box. */
  readonly onPick: (start: Start) => void;
}

/** A short row of what a new thread could start from, under its message box; nothing when there's none. */
export function NewThreadStarts(props: StartsProps) {
  return props.github ? <WithPulls {...props} /> : <StartRow {...props} pulls={[]} />;
}

function WithPulls(props: StartsProps) {
  const feed = useAtomValue(githubFeedAtom(githubFeedKey("mine", false)));
  return <StartRow {...props} pulls={feed.items} />;
}

function StartRow({
  mode,
  folder,
  onPick,
  pulls,
}: StartsProps & { readonly pulls: ReadonlyArray<FeedItem> }) {
  const tasks = listTasks(useAtomValue(tasksAtom));
  const { prompts } = usePrompts();
  const starts = startsFor({ mode, folder, tasks, prompts, pulls });
  if (starts.length === 0) return null;
  return (
    <ul aria-label="Start from" className="flex max-w-full flex-wrap justify-center gap-1.5">
      {starts.map((start, index) => {
        const Icon = icons[start.kind];
        return (
          <li
            key={start.key}
            style={{ animationDelay: `${120 + index * 40}ms` }}
            className="animate-[question-settle_480ms_cubic-bezier(0.2,0.8,0.2,1)_backwards] motion-reduce:animate-none"
          >
            <Button
              onClick={() => onPick(start)}
              title={`${kindLabels[start.kind]}: ${start.text}`}
              className="flex h-7 max-w-64 items-center gap-1.5 rounded-full border border-line-subtle bg-surface-raised px-2.5 text-meta text-fg-secondary transition-colors duration-150 hover:bg-surface-hover hover:text-fg-primary max-md:h-9 max-md:text-[14px]"
            >
              <Icon
                size={13}
                strokeWidth={1.75}
                aria-label={kindLabels[start.kind]}
                className={`shrink-0 ${start.kind === "pull" ? "text-error-text" : "text-fg-tertiary"}`}
              />
              <span className="truncate">{start.label}</span>
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
