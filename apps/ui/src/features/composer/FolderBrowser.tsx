import type { BrowsedFolder, FolderBrowse } from "@cerium/rpc";
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import {
  ChevronRight,
  CornerDownLeft,
  Folder,
  FolderGit2,
  FolderPlus,
  FolderSymlink,
  House,
  LoaderCircle,
  Search,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";

import { browseFoldersAtom, createFolder } from "../../backend/projects.ts";
import { ScrollArea } from "../../components/ui/ScrollArea.tsx";
import { Tooltip } from "../../components/ui/Tooltip.tsx";
import { messageOf } from "../viewer/previews.tsx";
import { childPath, filterFolders, looksLikePath, visibleCrumbs } from "./folderPaths.ts";

/** Crumbs shown before the middle ones fold into an ellipsis. */
const MAX_CRUMBS = 4;

/**
 * Browses the driven machine's folders, read by its backend so it works the same in a browser tab,
 * the desktop app and on a machine driven from another. The open folder is the choice: clicking a
 * folder opens it, and the dialog's button takes whatever is open.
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
  /** The open folder, each time it changes; undefined until the first one is read. */
  readonly onChange: (path: string | undefined) => void;
}) {
  const [dir, setDir] = useState(start ?? "");
  const result = useAtomValue(browseFoldersAtom(dir));
  const refresh = useAtomRefresh(browseFoldersAtom(dir));
  const [shown, setShown] = useState<FolderBrowse>();
  const [error, setError] = useState<string>();
  /** The row the keyboard is on; Enter opens it. */
  const [active, setActive] = useState<string>();
  const [query, setQuery] = useState("");
  const [newName, setNewName] = useState<string>();
  const [createError, setCreateError] = useState<string>();
  const [creating, setCreating] = useState(false);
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

  const path = shown?.path;
  useEffect(() => onChange(path), [path, onChange]);
  useEffect(() => {
    if (active !== undefined)
      document.getElementById(optionId(listId, active))?.scrollIntoView({ block: "nearest" });
  }, [active, listId]);

  const separator = shown?.separator ?? "/";
  const pathTyped = looksLikePath(query);
  // Hidden folders show once what's typed starts with a dot, as a shell completes them.
  const wantsHidden = query.trimStart().startsWith(".");
  const base = shown ? shown.folders.filter((folder) => wantsHidden || folder.hidden !== true) : [];
  const visible = pathTyped ? [] : filterFolders(base, query);
  const loading = AsyncResult.isInitial(result) || result.waiting;

  const go = (to: string) => {
    setDir(to);
    setActive(undefined);
    setQuery("");
    setError(undefined);
    setNewName(undefined);
    inputRef.current?.focus();
  };
  const open = (name: string) => shown && go(childPath(shown.path, name, separator));

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (visible.length === 0) return;
      const at = visible.findIndex((folder) => folder.name === active);
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next =
        at === -1 ? (step > 0 ? 0 : visible.length - 1) : (at + step + visible.length) % visible.length;
      setActive(visible[next]!.name);
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      // Enter opens the folder that is highlighted or typed; with neither, it takes the open folder.
      if (pathTyped) {
        event.preventDefault();
        go(query.trim());
      } else if (active !== undefined) {
        event.preventDefault();
        open(active);
      }
    } else if (event.key === "Backspace" && query === "" && shown?.parent) {
      event.preventDefault();
      go(shown.parent);
    }
  };

  const create = async () => {
    const name = newName?.trim();
    if (!shown || !name) return;
    setCreating(true);
    setCreateError(undefined);
    try {
      await make({ payload: { parent: shown.path, name } });
      refresh();
      open(name);
    } catch (cause) {
      setCreateError(
        typeof cause === "object" && cause !== null && "message" in cause && typeof cause.message === "string"
          ? cause.message
          : "Cerium couldn't make that folder.",
      );
    } finally {
      setCreating(false);
    }
  };

  const crumbs = shown ? visibleCrumbs(shown.path, shown.home, separator) : [];
  const folded = crumbs.length > MAX_CRUMBS;
  const shownCrumbs = folded ? [crumbs[0]!, ...crumbs.slice(-(MAX_CRUMBS - 1))] : crumbs;
  const hiddenCount = shown ? shown.folders.length - base.length : 0;

  return (
    <div
      className={`flex flex-col overflow-hidden rounded-xl border border-line-strong ${disabled ? "pointer-events-none opacity-60" : ""}`}
      aria-disabled={disabled}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line-subtle pr-1.5 pl-3 max-md:h-12">
        <Search size={14} strokeWidth={1.75} className="shrink-0 text-fg-tertiary" />
        <input
          ref={inputRef}
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={active === undefined ? undefined : optionId(listId, active)}
          aria-label="Find a folder, or type a path"
          placeholder={
            separator === "\\" ? "Find a folder, or type a path like D:\\" : "Find a folder, or type a path"
          }
          spellCheck={false}
          autoComplete="off"
          disabled={disabled}
          value={query}
          onChange={(event) => {
            const next = event.currentTarget.value;
            setQuery(next);
            setActive(
              next.trim() === "" || looksLikePath(next) ? undefined : filterFolders(base, next)[0]?.name,
            );
          }}
          onKeyDown={onKeyDown}
          className="h-full min-w-0 flex-1 bg-transparent text-body text-fg-primary outline-none placeholder:text-fg-tertiary max-md:text-[15px]"
        />
        {loading && shown ? (
          <LoaderCircle size={14} strokeWidth={1.75} className="shrink-0 animate-spin text-fg-tertiary" />
        ) : null}
        <Tooltip label="New folder">
          <button
            type="button"
            aria-label="New folder"
            disabled={!shown}
            onClick={() => {
              setCreateError(undefined);
              setNewName("");
            }}
            className="grid size-7 shrink-0 place-items-center rounded-md text-fg-tertiary transition-colors hover:bg-surface-hover hover:text-fg-primary disabled:opacity-40 max-md:size-9"
          >
            <FolderPlus size={15} strokeWidth={1.75} />
          </button>
        </Tooltip>
      </div>

      <nav aria-label="Folder path" className="flex h-8 shrink-0 items-center overflow-hidden px-1.5 pt-1">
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
                aria-label={"home" in crumb ? "Home" : undefined}
                className={`flex items-center truncate rounded-md px-1.5 py-0.5 text-meta transition-colors hover:bg-surface-hover hover:text-fg-primary max-md:text-[14px] ${
                  last ? "font-medium text-fg-primary" : "max-w-28 text-fg-tertiary"
                }`}
              >
                {"home" in crumb ? <House size={13} strokeWidth={1.75} /> : crumb.name}
              </button>
            </span>
          );
        })}
      </nav>

      <ScrollArea className="h-64 max-md:h-[min(18rem,40dvh)]" viewportClassName="scroll-py-1">
        {/* A listbox the search field drives, as a combobox's list; `select` can't hold these rows. */}
        {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role */}
        <div id={listId} role="listbox" aria-label="Folders" className="flex flex-col px-1 pb-1">
          {newName !== undefined ? (
            <NewFolderRow
              name={newName}
              busy={creating}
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
              className={`${rowClass} bg-surface-hover text-fg-secondary`}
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
              active={folder.name === active}
              onOpen={() => open(folder.name)}
            />
          ))}
          {!shown ? (
            <p className="px-2 py-8 text-center text-meta text-fg-tertiary">Reading folders…</p>
          ) : visible.length === 0 && !pathTyped && newName === undefined ? (
            <p className="px-2 py-8 text-center text-meta text-fg-tertiary">
              {query.trim() !== ""
                ? `No folder here matches “${query.trim()}”.`
                : hiddenCount > 0
                  ? "Only hidden folders are here. Type . to see them."
                  : "No folders inside this one."}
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
    </div>
  );
}

const optionId = (listId: string, name: string) => `${listId}-${encodeURIComponent(name)}`;

const rowClass =
  "flex w-full cursor-default items-center gap-2.5 rounded-lg px-2 py-1.5 text-left outline-none select-none max-md:py-2.5";

function FolderRow({
  id,
  folder,
  active,
  onOpen,
}: {
  readonly id: string;
  readonly folder: BrowsedFolder;
  readonly active: boolean;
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
      aria-selected={active}
      tabIndex={-1}
      onClick={onOpen}
      className={`${rowClass} ${active ? "bg-surface-hover" : "hover:bg-surface-hover"}`}
    >
      <Icon
        size={15}
        strokeWidth={1.75}
        className={`shrink-0 ${folder.repository ? "text-fg-secondary" : "text-fg-tertiary"}`}
      />
      <span
        className={`min-w-0 flex-1 truncate text-body ${folder.hidden ? "text-fg-tertiary" : "text-fg-primary"}`}
      >
        {folder.name}
      </span>
      {folder.repository ? <span className="shrink-0 text-caption text-fg-tertiary">git</span> : null}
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
    <div className="flex flex-col gap-1 px-2 py-1">
      <div className="flex items-center gap-2.5">
        <FolderPlus size={15} strokeWidth={1.75} className="shrink-0 text-fg-tertiary" />
        <input
          // It appears because the user asked to name a folder.
          // oxlint-disable-next-line jsx-a11y/no-autofocus
          autoFocus
          aria-label="New folder's name"
          placeholder="Name the new folder, then press Enter"
          spellCheck={false}
          autoComplete="off"
          disabled={busy}
          value={name}
          onChange={(event) => onName(event.currentTarget.value)}
          onBlur={() => {
            if (name.trim() === "" && !busy) onCancel();
          }}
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
          className="h-7 min-w-0 flex-1 rounded-md border border-line-strong bg-transparent px-2 text-body text-fg-primary outline-none placeholder:text-fg-tertiary focus-visible:border-fg-tertiary max-md:h-9"
        />
      </div>
      {error ? <p className="pl-6.5 text-meta text-error-text">{error}</p> : null}
    </div>
  );
}
