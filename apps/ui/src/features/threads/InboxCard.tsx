import { Button } from "@base-ui/react/button";
import {
  Check,
  CheckSquare,
  ChevronDown,
  Clock,
  Ellipsis,
  Inbox,
  Monitor,
  Pin,
  type LucideIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import {
  ContextMenuArea,
  MenuItem,
  MenuPopup,
  MenuRoot,
  MenuSubmenu,
  MenuTrigger,
} from "../../components/ui/Menu.tsx";
import { Tooltip } from "../../components/ui/Tooltip.tsx";
import { shortAgo } from "../../lib/time.ts";
import { useMinute } from "../../lib/useMinute.ts";
import { paneDrag, THREAD_DRAG_TYPE } from "../split/drag.ts";
import { SelectBox, type SelectMode } from "./BulkBar.tsx";
import { DeleteThreadDialog } from "./Delete.tsx";
import { LaterDateDialog, LaterMenuItems } from "./LaterMenu.tsx";
import { LaterSheet } from "./LaterSheet.tsx";
import type { CardDigest } from "./digest.ts";
import { needsYou, type ThreadSummary } from "./model.ts";
import { tookLabel } from "./runs.ts";
import { TitleField, useRename, type RenameThread } from "./Rename.tsx";
import { ProviderStack, ThreadMark } from "./StatusIndicator.tsx";
import { SwipeableCard, type SwipeAction } from "./SwipeableCard.tsx";
import type { RowControls } from "./ThreadRow.tsx";

/** A one-click action on a card, shown on hover in place of its time; `key` runs it from the keyboard. */
export interface CardAction {
  readonly icon: LucideIcon;
  readonly label: string;
  /** A letter that runs it while the card has focus. */
  readonly key?: string;
  /** Resolves whether the card's thread really went to the other list; the card comes back if not. */
  readonly run: () => Promise<boolean>;
}

/**
 * What touch swipes do: right runs `primary` (Done archives, Inbox brings the thread back), left
 * reveals Later and More. Every one of them is in the card's menu too.
 */
export interface CardSwipe {
  readonly primary?: { readonly kind: "done" | "inbox"; readonly run: () => Promise<boolean> };
  readonly later?: () => Promise<boolean>;
}

export interface InboxCardProps {
  readonly thread: ThreadSummary;
  readonly selected: boolean;
  readonly pinned: boolean;
  /** What the right end says while the card rests: by default how long ago it last changed. */
  readonly when?: string;
  readonly actions: ReadonlyArray<CardAction>;
  /** Opens the thread; `newTab` keeps it in a tab of its own rather than the preview. */
  readonly onSelect: (threadId: string, newTab?: boolean) => void;
  readonly onRename: RenameThread;
  /** The menu's items; none when the thread has no actions here. */
  readonly menu?: (controls: RowControls) => ReactNode;
  readonly onLater?: (until: number) => Promise<boolean>;
  readonly onDelete?: (threadId: string) => void;
  /** Touch swipes on the card; none leaves it to the menu alone. */
  readonly swipe?: CardSwipe;
  /**
   * Bulk picking: whether the card is picked (`mixed` for a run with some threads picked), and
   * how a click picks it. Ctrl or ⌘ ticks instead of opening; Shift ticks a run of the list.
   */
  readonly selection?: {
    readonly active: boolean;
    readonly checked: boolean;
    readonly mixed: boolean;
    readonly onToggle: (mode: SelectMode) => void;
  };
  /**
   * Makes it a multi-agent run's card, `thread` summing up its threads: a click folds out the
   * comparison of them below it rather than opening one, and the meta line ends in `tally`.
   */
  readonly group?: {
    readonly count: number;
    readonly open: boolean;
    readonly onToggle: () => void;
    readonly tally: ReactNode;
  };
  /** What the second line says of where the thread stands, in place of only its project. */
  readonly digest?: CardDigest;
  /** Answers the tool request `digest` asks, from the card. */
  readonly onAnswer?: (decision: "allow" | "deny") => void;
}

const asks = { awaitingApproval: "Needs you", failed: "Failed" } as const;

/**
 * A thread in the inbox, Later or Archive: its title over where it is, with its status on its
 * project's badge. Hovering shows its quick actions in place of its time, beside the menu.
 */
export function InboxCard({
  thread,
  selected,
  pinned,
  when,
  actions,
  onSelect,
  onRename,
  menu,
  onLater,
  onDelete,
  group,
  selection,
  swipe,
  digest,
  onAnswer,
}: InboxCardProps) {
  const now = useMinute();
  const [deleting, setDeleting] = useState(false);
  const [deleteMounted, setDeleteMounted] = useState(false);
  if (deleting && !deleteMounted) setDeleteMounted(true);
  const [leaving, setLeaving] = useState(false);
  const [customLater, setCustomLater] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuMounted, setMenuMounted] = useState(false);
  if (menuOpen && !menuMounted) setMenuMounted(true);
  const [laterSheet, setLaterSheet] = useState(false);
  const [laterSheetMounted, setLaterSheetMounted] = useState(false);
  if (laterSheet && !laterSheetMounted) setLaterSheetMounted(true);
  const { editing, start, finish, title, row } = useRename(thread, onRename);
  const unread = thread.unread && !selected;
  const status =
    needsYou(thread) && (thread.status === "awaitingApproval" || thread.status === "failed")
      ? thread.status
      : undefined;
  const offline = thread.elsewhere?.online === false;
  const renderMenuItems =
    menu === undefined
      ? undefined
      : () => (
          <>
            {selection && !selection.active ? (
              <MenuItem icon={CheckSquare} onClick={() => selection.onToggle("toggle")}>
                Select
              </MenuItem>
            ) : null}
            {onLater ? (
              <MenuSubmenu icon={Clock} label="Later">
                <LaterMenuItems onPick={onLater} onCustom={() => setCustomLater(true)} />
              </MenuSubmenu>
            ) : null}
            {menu({ rename: start, remove: () => setDeleting(true) })}
          </>
        );
  // The card fades out as an action takes it to another list. It comes back only if the action
  // says it didn't go (or can't say); a successful one keeps it hidden until the list removes it.
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const running = useRef(false);
  const run = async (action: Pick<CardAction, "run">) => {
    if (running.current) return;
    running.current = true;
    setLeaving(true);
    let done = false;
    try {
      done = await action.run();
    } catch {
      done = false;
    }
    if (!mounted.current) return;
    if (!done) {
      running.current = false;
      setLeaving(false);
    }
  };
  const primary = swipe?.primary;
  const later = swipe?.later;
  const leadingSwipe: SwipeAction | undefined =
    primary === undefined
      ? undefined
      : primary.kind === "done"
        ? { label: "Done", icon: Check, tone: "success", leaves: true, run: primary.run }
        : { label: "Inbox", icon: Inbox, tone: "accent", leaves: true, run: primary.run };
  const trailingSwipe: Array<SwipeAction> = [];
  if (later)
    trailingSwipe.push({
      label: "Later",
      icon: Clock,
      tone: "accent",
      leaves: true,
      run: later,
      // A tap offers Later's choices; a full swipe takes the default.
      ...(onLater ? { tap: () => setLaterSheet(true) } : {}),
    });
  if (swipe && renderMenuItems !== undefined)
    trailingSwipe.push({
      label: "More",
      icon: Ellipsis,
      tone: "neutral",
      leaves: false,
      run: () => setMenuOpen(true),
    });
  // Room the quick actions and the menu button take at the right end on hover.
  const room = (actions.length + (renderMenuItems === undefined ? 0 : 1)) * 24;

  const cardClass = `grid w-full grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-0.5 rounded-lg px-2 pt-2 pb-2.25 text-left text-body transition-[background-color,opacity,padding-left] duration-[150ms,150ms,180ms] ease-out-soft data-popup-open:bg-surface-active max-md:gap-x-3 max-md:rounded-xl max-md:px-2.5 max-md:py-2.5 max-md:text-[15px] ${selection?.active ? "pl-8 max-md:pl-8" : ""} ${
    leaving ? "opacity-0" : ""
  } ${selected || editing ? "bg-surface-selected" : "hover:bg-surface-hover"}`;
  const titleClass = `min-w-0 truncate ${
    unread || selected ? "font-medium text-fg-primary" : "text-fg-secondary"
  }`;

  const content = (
    <>
      <span className="row-span-2 self-start pt-px max-md:pt-0.5">
        <ThreadMark thread={thread} unread={unread} {...(group ? { count: group.count } : {})} />
      </span>
      {editing ? (
        <TitleField title={thread.title} onDone={finish} className={`-mx-1 h-5.5 ${titleClass}`} />
      ) : (
        <span className={titleClass}>{title}</span>
      )}
      <span
        style={{ "--room": `${room}px` } as CSSProperties}
        className={`flex min-w-7 justify-end text-meta whitespace-nowrap text-fg-tertiary tabular-nums transition-[min-width] duration-150 md:group-hover/row:min-w-(--room) md:group-has-[:focus-visible]/row:min-w-(--room) md:group-has-[[data-popup-open]]/row:min-w-(--room) max-md:text-[13px] ${
          renderMenuItems === undefined ? "" : "max-md:min-w-9 pointer-coarse:min-w-9"
        }`}
      >
        <span className="transition-opacity duration-150 md:group-hover/row:opacity-0 md:group-has-[:focus-visible]/row:opacity-0 md:group-has-[[data-popup-open]]/row:opacity-0 pointer-coarse:hidden">
          {when ??
            // A thread at work says how long its turn has run, rather than that it changed just now.
            (digest?.kind === "working" && digest.since !== undefined
              ? tookLabel(Math.max(0, now - digest.since))
              : shortAgo(thread.updatedAt, now))}
        </span>
      </span>
      <span className="col-start-2 col-end-4 flex min-w-0 items-center gap-1.5 text-meta text-fg-tertiary max-md:text-[13px]">
        <span className="min-w-0 flex-1 truncate">
          {digest ? (
            <>
              <DigestLine digest={digest} />
              <> · {thread.project ?? "No project"}</>
              {group ? <> · {group.tally}</> : null}
            </>
          ) : status ? (
            <>
              <span
                className={`font-medium ${status === "failed" ? "text-error-text" : "text-attention-text"}`}
              >
                {asks[status]}
              </span>
              {" · "}
            </>
          ) : null}
          {digest ? null : (
            <>
              {thread.project ?? "No project"}
              {thread.worktree ? (
                <>
                  {" · "}
                  <span className="font-mono text-caption max-md:text-[12px]">{thread.worktree.branch}</span>
                </>
              ) : null}
              {group ? <> · {group.tally}</> : null}
            </>
          )}
        </span>
        {pinned ? <Pin size={11} strokeWidth={2} aria-label="Pinned" className="shrink-0" /> : null}
        {thread.machine ? (
          <span
            title={offline ? `On ${thread.machine}, which is offline` : `On ${thread.machine}`}
            className={`shrink-0 ${offline ? "opacity-60" : ""}`}
          >
            <Monitor size={11} strokeWidth={2} aria-label={`On ${thread.machine}`} />
          </span>
        ) : null}
        {/* The lead's harness is on the mark; the rest only when they differ from it. */}
        {group ? (
          <ChevronDown
            size={13}
            strokeWidth={1.75}
            aria-hidden
            className={`shrink-0 transition-transform duration-150 ${group.open ? "rotate-180" : ""}`}
          />
        ) : new Set(thread.providers).size > 1 ? (
          <ProviderStack providers={thread.providers} />
        ) : null}
      </span>
    </>
  );

  if (editing) return <div className={cardClass}>{content}</div>;
  const button = (
    <Button
      ref={row}
      // With bulk picking, Ctrl or ⌘ ticks the card and Shift ticks a run of the list; else
      // Ctrl or the middle button opens it in a tab of its own.
      onClick={(event) => {
        if (selection !== undefined && event.shiftKey) selection.onToggle("range");
        else if (selection !== undefined && (event.ctrlKey || event.metaKey)) selection.onToggle("toggle");
        else if (group) group.onToggle();
        else onSelect(thread.id, selection === undefined && (event.ctrlKey || event.metaKey));
      }}
      onMouseDown={(event) => {
        if (event.button === 1) event.preventDefault();
      }}
      onAuxClick={(event) => {
        if (event.button === 1 && group === undefined) onSelect(thread.id, true);
      }}
      onKeyDown={(event) => {
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        const action = actions.find((candidate) => candidate.key === event.key.toLowerCase());
        if (action === undefined) return;
        event.preventDefault();
        void run(action);
      }}
      data-thread={thread.id}
      aria-current={selected ? "page" : undefined}
      aria-expanded={group?.open}
      aria-label={[
        status ? asks[status] : undefined,
        title,
        thread.project,
        digest ? digestText(digest) : undefined,
      ]
        .filter(Boolean)
        .join(", ")}
      // Dragged onto the conversation, it opens beside it, or in its place.
      draggable={group === undefined}
      onDragStart={(event) => {
        event.dataTransfer.setData(THREAD_DRAG_TYPE, thread.id);
        event.dataTransfer.effectAllowed = "move";
        paneDrag.begin({ kind: "thread", key: thread.id }, event.clientX, event.clientY);
      }}
      onDragEnd={() => paneDrag.cancel()}
      title={thread.project ? `${title}\n${thread.project}` : title}
      className={cardClass}
    >
      {content}
    </Button>
  );

  return (
    <>
      {onLater && later && laterSheetMounted ? (
        <LaterSheet
          open={laterSheet}
          onOpenChange={setLaterSheet}
          onPick={(until) => void run({ run: () => onLater(until) })}
          onCustom={() => setCustomLater(true)}
        />
      ) : null}
      {onLater && customLater ? (
        <LaterDateDialog onPick={onLater} onClose={() => setCustomLater(false)} />
      ) : null}
      <SwipeableCard
        leading={leadingSwipe}
        trailing={trailingSwipe}
        disabled={selection?.active === true || deleting}
      >
        <div className="group/row relative">
          {renderMenuItems === undefined ? (
            button
          ) : (
            <ContextMenuArea menu={renderMenuItems}>{button}</ContextMenuArea>
          )}
          {digest?.kind === "asks" && digest.permission && onAnswer ? (
            <div className="flex gap-1.5 pr-2 pb-2 pl-[38px] max-md:pl-[42px]">
              <Button
                aria-label={`Allow: ${digest.text}`}
                onClick={() => onAnswer("allow")}
                className="h-6 rounded-md bg-accent px-2.5 text-meta font-medium text-accent-fg transition-opacity hover:opacity-90 max-md:h-9 max-md:px-3.5 max-md:text-[14px]"
              >
                Allow
              </Button>
              <Button
                aria-label={`Deny: ${digest.text}`}
                onClick={() => onAnswer("deny")}
                className="h-6 rounded-md border border-line-subtle px-2.5 text-meta text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg-primary max-md:h-9 max-md:px-3.5 max-md:text-[14px]"
              >
                Deny
              </Button>
            </div>
          ) : null}
          {selection ? (
            <SelectBox
              visible={selection.active}
              returnFocus={() => row.current?.focus({ preventScroll: true })}
              checked={selection.active && selection.checked}
              mixed={selection.active && selection.mixed}
              label={group ? `Select these ${group.count} threads` : `Select “${title}”`}
              onChange={() => selection.onToggle("toggle")}
              className="left-2 top-1/2 -translate-y-1/2"
            />
          ) : null}
          <div className="absolute top-1.5 right-1.5 flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-has-[[data-popup-open]]/row:opacity-100 focus-within:opacity-100 md:group-hover/row:opacity-100 max-md:top-2 pointer-coarse:opacity-100">
            {actions.map((action) => (
              <Tooltip
                key={action.label}
                label={action.label}
                {...(action.key ? { shortcut: action.key.toUpperCase() } : {})}
              >
                <Button
                  aria-label={`${action.label}: “${title}”`}
                  onClick={() => void run(action)}
                  className="grid size-5.5 place-items-center rounded-md text-fg-tertiary transition-colors hover:bg-surface-active hover:text-fg-primary pointer-coarse:hidden"
                >
                  <action.icon size={13} strokeWidth={1.75} />
                </Button>
              </Tooltip>
            ))}
            {renderMenuItems === undefined ? null : (
              <MenuRoot open={menuOpen} onOpenChange={setMenuOpen}>
                <MenuTrigger>
                  <Button
                    aria-label={`More actions for “${title}”`}
                    className="grid size-5.5 place-items-center rounded-md text-fg-tertiary transition-colors hover:bg-surface-active hover:text-fg-primary data-popup-open:bg-surface-active data-popup-open:text-fg-primary max-md:size-9 pointer-coarse:size-9"
                  >
                    <Ellipsis size={14} strokeWidth={1.75} />
                  </Button>
                </MenuTrigger>
                <MenuPopup>{menuMounted ? renderMenuItems() : null}</MenuPopup>
              </MenuRoot>
            )}
          </div>
        </div>
      </SwipeableCard>
      {onDelete && deleteMounted ? (
        <DeleteThreadDialog
          thread={thread}
          open={deleting}
          onOpenChange={setDeleting}
          onConfirm={() => onDelete(thread.id)}
        />
      ) : null}
    </>
  );
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** The digest in words, for the card's accessible name. */
const digestText = (digest: CardDigest): string => {
  switch (digest.kind) {
    case "asks":
      return `Needs you: ${digest.text}`;
    case "failed":
      return `Failed: ${digest.text}`;
    case "working":
      return digest.step ?? "Working";
    case "finished":
      return [
        digest.files > 0
          ? `${digest.added} added, ${digest.removed} removed in ${plural(digest.files, "file")}`
          : undefined,
        digest.findings === undefined ? undefined : plural(digest.findings, "finding"),
        digest.ci === undefined ? undefined : `CI ${digest.ci}`,
      ]
        .filter(Boolean)
        .join(", ");
  }
};

const ciText = { running: "CI running", passed: "CI passed", failed: "CI failed" } as const;

/** The second line's lead: the request, the step and its clock, or the outcome. */
function DigestLine({ digest }: { digest: CardDigest }) {
  switch (digest.kind) {
    case "asks":
      return <span className="text-attention-text">{digest.text}</span>;
    case "failed":
      return (
        <>
          <span className="font-medium text-error-text">Failed</span> · {digest.text}
        </>
      );
    case "working":
      return <span className="text-running-text">{digest.step ?? "Working"}</span>;
    case "finished": {
      const parts: Array<ReactNode> = [];
      if (digest.files > 0)
        parts.push(
          <span key="lines" className="tabular-nums">
            <span className="text-success-text">+{digest.added}</span>{" "}
            <span className="text-error-text">−{digest.removed}</span> · {plural(digest.files, "file")}
          </span>,
        );
      if (digest.findings !== undefined)
        parts.push(
          <span key="findings" className={digest.findings > 0 ? "text-attention-text" : ""}>
            {digest.findings === 0 ? "Review clean" : plural(digest.findings, "finding")}
          </span>,
        );
      if (digest.ci !== undefined)
        parts.push(
          <span
            key="ci"
            className={
              digest.ci === "failed" ? "text-error-text" : digest.ci === "passed" ? "text-success-text" : ""
            }
          >
            {ciText[digest.ci]}
          </span>,
        );
      return parts.flatMap((part, index) => (index === 0 ? [part] : [" · ", part]));
    }
  }
}
