import type { BrowsedFolder, FolderBrowse } from "@cerium/rpc";
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import {
  ArrowUp,
  Check,
  ChevronRight,
  CornerDownLeft,
  Eye,
  EyeOff,
  Folder,
  FolderGit2,
  FolderPlus,
  FolderSymlink,
  HardDrive,
  House,
  LoaderCircle,
  Search,
} from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type RefObject,
} from "react";

import { browseFoldersAtom, createFolder } from "../../backend/projects.ts";
import { ScrollArea } from "../../components/ui/ScrollArea.tsx";
import { Tooltip } from "../../components/ui/Tooltip.tsx";
import { messageOf } from "../viewer/previews.tsx";
import { childPath, crumbsOf, filterFolders, homeRelative, looksLikePath } from "./folderPaths.ts";

/** Crumbs shown before the middle ones fold into an ellipsis. */
const MAX_CRUMBS = 4;

/**
 * Browses the driven machine's folders to choose one, read by its backend so it works the same in a
 * browser tab, the desktop app and on a machine driven from another. Clicking a folder chooses it;
 * double-clicking, its arrow or Enter opens it. With none chosen, the open folder is the choice.
 */
export function FolderBrowser({
  start,
  disabled = false,
  searchRef,
  onChange,
}: {
  /** The folder to open first; home when absent or when it can't be read. */
  readonly start?: string | undefined;
  readonly disabled?: boolean;
  /** The search field, for a dialog to focus as it opens. */
  readonly searchRef?: RefObject<HTMLInputElement | null>;
  /** The folder chosen, each time it changes; undefined until the first folder is read. */
  readonly onChange: (path: string | undefined) => void;
}) {
  const [dir, setDir] = useState(start ?? "");
  const result = useAtomValue(browseFoldersAtom(dir));
  const refresh = useAtomRefresh(browseFoldersAtom(dir));
  const [shown, setShown] = useState<FolderBrowse>();
  const [error, setError] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const [query, setQuery] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const [newName, setNewName] = useState<string>();
  const [createError, setCreateError] = useState<string>();
  const [creatingNow, setCreatingNow] = useState(false);
  const make = useAtomSet(createFolder, { mode: "promise" });
  const listId = useId();
  const ownRef = useRef<HTMLInputElement>(null);
  const inputRef = searchRef ?? ownRef;

  useEffect(() => {
    if (AsyncResult.isSuccess(result)) {
      setShown(result.value);
      setError(undefined);
    } else if (AsyncResult.isFailure(result)) {
      // A start folder that's gone opens home instead, without a word.
      if (shown === undefined && dir !== "") setDir("");
      else setError(messageOf(result.cause, "Cerium couldn't open that folder."));
    }
    // Only a new result moves what is shown.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  const separator = shown?.separator ?? "/";
  const base = shown ? shown.folders.filter((folder) => showHidden || folder.hidden !== true) : [];
  const pathTyped = looksLikePath(query);
  const visible = pathTyped ? base : filterFolders(base, query);
  const chosen = shown
    ? selected === undefined
      ? shown.path
      : childPath(shown.path, selected, separator)
    : undefined;
  const loading = AsyncResult.isInitial(result) || result.waiting;

  useEffect(() => onChange(chosen), [chosen, onChange]);
  useEffect(() => {
    if (selected !== undefined)
      document.getElementById(optionId(listId, selected))?.scrollIntoView({ block: "nearest" });
  }, [selected, listId]);

  const go = (path: string) => {
    setDir(path);
    setSelected(undefined);
    setQuery("");
    setError(undefined);
    setNewName(undefined);
    inputRef.current?.focus();
  };
  const open = (name: string) => shown && go(childPath(shown.path, name, separator));

  const move = (step: number) => {
    if (visible.length === 0) return;
    const at = visible.findIndex((folder) => folder.name === selected);
    const next =
      at === -1 ? (step > 0 ? 0 : visible.length - 1) : Math.min(visible.length - 1, Math.max(0, at + step));
    setSelected(visible[next]!.name);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      // Enter opens the folder that is highlighted or typed; with neither, it submits the form.
      if (pathTyped) {
        event.preventDefault();
        go(query.trim());
      } else if (selected !== undefined) {
        event.preventDefault();
        open(selected);
      }
    } else if (event.key === "ArrowRight" && selected !== undefined && query === "") {
      event.preventDefault();
      open(selected);
    } else if ((event.key === "Backspace" || event.key === "ArrowLeft") && query === "" && shown?.parent) {
      event.preventDefault();
      go(shown.parent);
    }
  };

  const create = async () => {
    if (!shown || newName === undefined || newName.trim() === "") return;
    setCreatingNow(true);
    setCreateError(undefined);
    try {
      await make({ payload: { parent: shown.path, name: newName.trim() } });
      const name = newName.trim();
      setNewName(undefined);
      refresh();
      setSelected(name);
      inputRef.current?.focus();
    } catch (cause) {
      setCreateError(
        typeof cause === "object" && cause !== null && "message" in cause && typeof cause.message === "string"
          ? cause.message
          : "Cerium couldn't make that folder.",
      );
    } finally {
      setCreatingNow(false);
    }
  };

  const crumbs = shown ? crumbsOf(shown.path, separator) : [];
  const folded = crumbs.length > MAX_CRUMBS;
  const shownCrumbs = folded ? [crumbs[0]!, ...crumbs.slice(-(MAX_CRUMBS - 1))] : crumbs;

  return (
    <div
      className={`flex flex-col overflow-hidden rounded-xl border border-line-strong ${disabled ? "pointer-events-none opacity-60" : ""}`}
      aria-disabled={disabled}
    >
      <div className="flex h-10 items-center gap-0.5 border-b border-line-subtle px-1.5 max-md:h-12">
        <ToolButton label="Home" onClick={() => shown && go(shown.home)} disabled={!shown}>
          <House size={14} strokeWidth={1.75} />
        </ToolButton>
        <ToolButton
          label="Up a folder"
          onClick={() => shown?.parent && go(shown.parent)}
          disabled={!shown?.parent}
        >
          <ArrowUp size={14} strokeWidth={1.75} />
        </ToolButton>
        {shown && shown.roots.length > 1
          ? shown.roots.map((root) => (
              <ToolButton key={root} label={`Drive ${root}`} onClick={() => go(root)}>
                <span className="flex items-center gap-0.5 text-caption">
                  <HardDrive size={12} strokeWidth={1.75} />
                  {root.replace(/\\$/, "")}
                </span>
              </ToolButton>
            ))
          : null}
        <span className="mx-1 h-4 w-px shrink-0 bg-line-subtle" />
        <nav aria-label="Folder path" className="flex min-w-0 flex-1 items-center overflow-hidden">
          {shownCrumbs.map((crumb, index) => {
            const last = index === shownCrumbs.length - 1;
            return (
              <span key={crumb.path} className={`flex items-center ${last ? "min-w-0" : "shrink-0"}`}>
                {index > 0 ? (
                  <ChevronRight size={12} strokeWidth={1.75} className="shrink-0 text-fg-tertiary" />
                ) : null}
                {index === 1 && folded ? (
                  <>
                    <span className="px-1 text-meta text-fg-tertiary" title={shown?.path}>
                      …
                    </span>
                    <ChevronRight size={12} strokeWidth={1.75} className="shrink-0 text-fg-tertiary" />
                  </>
                ) : null}
                <button
                  type="button"
                  onClick={() => go(crumb.path)}
                  aria-current={last ? "location" : undefined}
                  className={`truncate rounded-md px-1.5 py-0.5 text-meta transition-colors hover:bg-surface-hover max-md:text-[14px] ${
                    last ? "font-medium text-fg-primary" : "max-w-28 text-fg-secondary"
                  }`}
                >
                  {crumb.name}
                </button>
              </span>
            );
          })}
        </nav>
        {loading && shown ? (
          <LoaderCircle
            size={13}
            strokeWidth={1.75}
            className="mx-1 shrink-0 animate-spin text-fg-tertiary"
          />
        ) : null}
        <ToolButton
          label={showHidden ? "Hide hidden folders" : "Show hidden folders"}
          pressed={showHidden}
          onClick={() => setShowHidden((was) => !was)}
        >
          {showHidden ? <Eye size={14} strokeWidth={1.75} /> : <EyeOff size={14} strokeWidth={1.75} />}
        </ToolButton>
        <ToolButton
          label="New folder"
          disabled={!shown}
          onClick={() => {
            setCreateError(undefined);
            setNewName("");
          }}
        >
          <FolderPlus size={14} strokeWidth={1.75} />
        </ToolButton>
      </div>

      {/* The label holds the input, which the rule can't see is a control. */}
      {/* oxlint-disable-next-line jsx-a11y/label-has-associated-control */}
      <label className="flex h-9 shrink-0 items-center gap-2 border-b border-line-subtle px-3 max-md:h-11">
        <Search size={13} strokeWidth={1.75} className="shrink-0 text-fg-tertiary" />
        <input
          ref={inputRef}
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={selected === undefined ? undefined : optionId(listId, selected)}
          aria-label="Find a folder, or type a path"
          placeholder="Find a folder, or type a path"
          spellCheck={false}
          autoComplete="off"
          disabled={disabled}
          value={query}
          onChange={(event) => {
            const next = event.currentTarget.value;
            setQuery(next);
            if (looksLikePath(next)) setSelected(undefined);
            else if (next.trim() !== "") setSelected(filterFolders(base, next)[0]?.name);
          }}
          onKeyDown={onKeyDown}
          className="h-full min-w-0 flex-1 bg-transparent text-body text-fg-primary outline-none placeholder:text-fg-tertiary max-md:text-[15px]"
        />
      </label>

      <ScrollArea className="h-64 max-md:h-[min(18rem,40dvh)]" viewportClassName="scroll-py-1">
        {/* A listbox the search field drives, as a combobox's list; `select` can't hold these rows. */}
        {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role */}
        <div id={listId} role="listbox" aria-label="Folders" className="flex flex-col p-1">
          {newName !== undefined ? (
            <NewFolderRow
              name={newName}
              busy={creatingNow}
              error={createError}
              onName={setNewName}
              onCreate={() => void create()}
              onCancel={() => {
                setNewName(undefined);
                inputRef.current?.focus();
              }}
            />
          ) : null}
          {pathTyped ? (
            <button
              type="button"
              onClick={() => go(query.trim())}
              className={`${rowClass} text-fg-secondary`}
            >
              <CornerDownLeft size={14} strokeWidth={1.75} className="shrink-0" />
              <span className="truncate text-body">
                Go to <span className="text-fg-primary">{query.trim()}</span>
              </span>
            </button>
          ) : null}
          {visible.map((folder) => (
            <FolderRow
              key={folder.name}
              id={optionId(listId, folder.name)}
              folder={folder}
              selected={folder.name === selected}
              onSelect={() => {
                setSelected(folder.name === selected ? undefined : folder.name);
                inputRef.current?.focus();
              }}
              onOpen={() => open(folder.name)}
            />
          ))}
          {!shown ? (
            <p className="px-2 py-6 text-center text-meta text-fg-tertiary">Reading folders…</p>
          ) : visible.length === 0 && !pathTyped && newName === undefined ? (
            <p className="px-2 py-6 text-center text-meta text-fg-tertiary">
              {query.trim() !== ""
                ? `No folder here matches “${query.trim()}”.`
                : base.length < shown.folders.length
                  ? "Only hidden folders are here."
                  : "There are no folders here."}
            </p>
          ) : null}
        </div>
      </ScrollArea>

      {error || shown?.truncated ? (
        <p
          role={error ? "alert" : undefined}
          className={`border-t border-line-subtle px-3 py-1.5 text-meta ${error ? "text-error-text" : "text-fg-tertiary"}`}
        >
          {error ?? "Showing the first 2,000 folders. Type a path to go deeper."}
        </p>
      ) : null}
      <div className="flex h-9 items-center gap-2 border-t border-line-subtle bg-surface-hover/40 px-3 text-meta max-md:h-11">
        <Check size={13} strokeWidth={2} className="shrink-0 text-fg-tertiary" />
        <span className="shrink-0 text-fg-tertiary">Selected</span>
        <span className="min-w-0 truncate font-medium text-fg-primary" title={chosen}>
          {chosen && shown ? homeRelative(chosen, shown.home, separator) : "…"}
        </span>
      </div>
    </div>
  );
}

const optionId = (listId: string, name: string) => `${listId}-${encodeURIComponent(name)}`;

const rowClass =
  "group/row flex w-full cursor-default items-center gap-2.5 rounded-lg px-2 py-1.5 text-left outline-none select-none max-md:py-2.5";

function FolderRow({
  id,
  folder,
  selected,
  onSelect,
  onOpen,
}: {
  readonly id: string;
  readonly folder: BrowsedFolder;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly onOpen: () => void;
}) {
  const Icon = folder.repository ? FolderGit2 : folder.link ? FolderSymlink : Folder;
  return (
    // The search field above drives the list from the keyboard; a row answers the pointer.
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events
    <div
      id={id}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role
      role="option"
      aria-selected={selected}
      tabIndex={-1}
      onClick={onSelect}
      onDoubleClick={onOpen}
      className={`${rowClass} ${selected ? "bg-accent/15 text-fg-primary" : "hover:bg-surface-hover"}`}
    >
      <Icon
        size={15}
        strokeWidth={1.75}
        className={`shrink-0 ${folder.repository ? "text-accent-text" : "text-fg-tertiary"} ${folder.hidden ? "opacity-60" : ""}`}
      />
      <span className={`min-w-0 flex-1 truncate text-body ${folder.hidden ? "text-fg-tertiary" : ""}`}>
        {folder.name}
      </span>
      {folder.repository ? (
        <span className="shrink-0 rounded-md border border-line-subtle px-1.5 text-caption text-fg-tertiary">
          git
        </span>
      ) : null}
      <button
        type="button"
        tabIndex={-1}
        aria-label={`Open ${folder.name}`}
        onClick={(event) => {
          event.stopPropagation();
          onOpen();
        }}
        className="grid size-6 shrink-0 place-items-center rounded-md text-fg-tertiary transition-colors hover:bg-surface-active hover:text-fg-primary max-md:size-8"
      >
        <ChevronRight size={14} strokeWidth={1.75} />
      </button>
    </div>
  );
}

function NewFolderRow({
  name,
  busy,
  error,
  onName,
  onCreate,
  onCancel,
}: {
  readonly name: string;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly onName: (name: string) => void;
  readonly onCreate: () => void;
  readonly onCancel: () => void;
}) {
  return (
    <div className="flex flex-col gap-1 px-2 py-1.5">
      <div className="flex items-center gap-2.5">
        <FolderPlus size={15} strokeWidth={1.75} className="shrink-0 text-fg-tertiary" />
        <input
          // It appears because the user asked to name a folder.
          // oxlint-disable-next-line jsx-a11y/no-autofocus
          autoFocus
          aria-label="New folder's name"
          placeholder="New folder's name"
          spellCheck={false}
          autoComplete="off"
          disabled={busy}
          value={name}
          onChange={(event) => onName(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              onCreate();
            } else if (event.key === "Escape") {
              // Escape leaves the name, not the dialog.
              event.preventDefault();
              event.stopPropagation();
              onCancel();
            }
          }}
          className="h-7 min-w-0 flex-1 rounded-md border border-line-strong bg-transparent px-2 text-body text-fg-primary outline-none placeholder:text-fg-tertiary focus-visible:border-fg-tertiary"
        />
        <button
          type="button"
          disabled={busy || name.trim() === ""}
          onClick={onCreate}
          className="h-7 shrink-0 rounded-md px-2 text-meta font-medium text-fg-primary transition-colors hover:bg-surface-hover disabled:opacity-40"
        >
          Create
        </button>
      </div>
      {error ? <p className="pl-6.5 text-meta text-error-text">{error}</p> : null}
    </div>
  );
}

function ToolButton({
  label,
  onClick,
  disabled,
  pressed,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly pressed?: boolean;
  readonly children: ReactElement;
}) {
  return (
    <Tooltip label={label}>
      <button
        type="button"
        aria-label={label}
        {...(pressed === undefined ? {} : { "aria-pressed": pressed })}
        disabled={disabled}
        onClick={onClick}
        className="grid h-7 min-w-7 shrink-0 place-items-center rounded-md px-1 text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg-primary disabled:opacity-40 aria-pressed:text-fg-primary max-md:h-9 max-md:min-w-9"
      >
        {children}
      </button>
    </Tooltip>
  );
}
