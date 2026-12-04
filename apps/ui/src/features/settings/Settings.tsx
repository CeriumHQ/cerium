import { Button } from "@base-ui/react/button";
import { ChevronRight } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ComponentType } from "react";

import { DICTATION, WEB } from "../../backend/target.ts";
import { SlidingHighlight } from "../../components/SlidingHighlight.tsx";
import { SearchBar } from "../../components/ui/SearchBar.tsx";
import type { HarnessIndicator } from "../threads/Sidebar.tsx";
import { AccountSettings } from "./Account.tsx";
import { ThreadSettings } from "./Agents.tsx";
import { AppearanceSettings } from "./Appearance.tsx";
import { CapabilitiesSettings } from "./Capabilities.tsx";
import { useDiscordPresenceAvailable } from "./discord.ts";
import { AboutSettings, GeneralSettings } from "./General.tsx";
import { settingsGlyphs, type GlyphProps } from "./glyphs.tsx";
import { HarnessSettings } from "./Harnesses.tsx";
import { IntegrationsSettings } from "./Integrations.tsx";
import { ShortcutsSettings } from "./Keyboard.tsx";
import { NotificationSettings } from "./Notifications.tsx";
import { SettingsPageContext, SettingsProject } from "./parts.tsx";
import { ProjectsSettings } from "./Projects.tsx";
import { PromptSettings } from "./Prompts.tsx";
import { TeamsSettings } from "./Teams.tsx";
import { UsageSettings } from "./Usage.tsx";

export type SettingsCategory =
  | "general"
  | "appearance"
  | "notifications"
  | "shortcuts"
  | "about"
  | "threads"
  | "capabilities"
  | "teams"
  | "prompts"
  | "harnesses"
  | "projects"
  | "usage"
  | "integrations"
  | "account";

export interface SettingsJump {
  readonly tab?: string | undefined;
  readonly anchor?: string | undefined;
}

interface Page {
  readonly id: SettingsCategory;
  readonly label: string;
  /** What the page holds, a phone's list shows under the name. */
  readonly description: string;
  readonly icon: ComponentType<GlyphProps>;
}

const page = (
  id: SettingsCategory,
  label: string,
  description: string,
  icon: ComponentType<GlyphProps>,
  offered = true,
): ReadonlyArray<Page> => (offered ? [{ id, label, description, icon }] : []);

const desktop = !WEB;

/** The pages under the headings the sidebar groups them in, each heading a part of Cerium. */
const groups: ReadonlyArray<{ readonly label: string; readonly pages: ReadonlyArray<Page> }> = [
  {
    label: "App",
    pages: [
      ...page(
        "general",
        "General",
        WEB
          ? "Composer and message box"
          : DICTATION
            ? "System, composer, dictation, storage"
            : "System, composer and storage",
        settingsGlyphs.general,
      ),
      ...page("appearance", "Appearance", "Theme, mode and display", settingsGlyphs.appearance),
      ...page(
        "notifications",
        "Notifications",
        "Alerts and sounds",
        settingsGlyphs.notifications,
        WEB || (typeof window !== "undefined" && window.cerium?.testNotification !== undefined),
      ),
      ...page("shortcuts", "Shortcuts", "Keyboard shortcuts and rebinds", settingsGlyphs.keyboard),
      ...page("about", "Updates & about", "Version, channel and notices", settingsGlyphs.updates),
    ],
  },
  {
    label: "Agents",
    pages: [
      ...page("threads", "Threads", "Models, access, titles and inbox", settingsGlyphs.threads),
      ...page(
        "capabilities",
        "Capabilities",
        "Advisor, effort router, computer use",
        settingsGlyphs.capabilities,
      ),
      ...page("teams", "Teams", "Roles mapped to models", settingsGlyphs.teams),
      ...page("prompts", "Prompts", "Text and commands on /", settingsGlyphs.prompts),
    ],
  },
  {
    label: "Workspace",
    pages: [
      ...page("harnesses", "Harnesses", "Installed CLIs and sign-ins", settingsGlyphs.harnesses),
      ...page("projects", "Projects", "Scripts, instructions, MCP and skills", settingsGlyphs.projects),
      ...page("usage", "Usage", "Limits, tokens and cost", settingsGlyphs.usage),
      ...page("integrations", "Integrations", "GitHub and external MCP", settingsGlyphs.integrations),
    ],
  },
  {
    label: "Account",
    pages: [...page("account", "Account", "Sign-in, devices and synced data", settingsGlyphs.account)],
  },
];

/** Every page in the sidebar's order, which the arrow keys step through. */
const pages = groups.flatMap((group) => group.pages);

const groupOf = (id: SettingsCategory) => groups.find((group) => group.pages.some((each) => each.id === id));

export interface SettingIndexEntry {
  readonly name: string;
  readonly category: SettingsCategory;
  readonly tab?: string | undefined;
  readonly anchor?: string | undefined;
  readonly keywords?: string | undefined;
  readonly desktopOnly?: boolean | undefined;
  readonly discordOnly?: boolean | undefined;
  readonly dictationOnly?: boolean | undefined;
}

/** Every setting by name, with its page, optional tab, and scroll anchor, for settings search. */
const rawIndex: ReadonlyArray<SettingIndexEntry> = [
  // General
  {
    name: "Open at login",
    category: "general",
    anchor: "start-at-login",
    keywords: "startup start with windows boot",
    desktopOnly: true,
  },
  {
    name: "Start with Windows",
    category: "general",
    anchor: "start-at-login",
    keywords: "startup login boot",
    desktopOnly: true,
  },
  {
    name: "Keep awake",
    category: "general",
    anchor: "keep-awake",
    keywords: "sleep power remote access",
    desktopOnly: true,
  },
  {
    name: "Open files in",
    category: "general",
    anchor: "editor",
    keywords: "editor vscode cursor zed jetbrains ide",
    desktopOnly: true,
  },
  {
    name: "cerium command",
    category: "general",
    anchor: "cli",
    keywords: "command line cli path launcher",
    desktopOnly: true,
  },
  {
    name: "Slim old threads",
    category: "general",
    anchor: "slim-threads",
    keywords: "storage database screenshots",
    desktopOnly: true,
  },
  {
    name: "Send crash reports",
    category: "general",
    anchor: "crash-reports",
    keywords: "privacy telemetry diagnostics",
    desktopOnly: true,
  },
  { name: "Welcome tour", category: "general", keywords: "onboarding guide", desktopOnly: true },
  // Updates & about
  { name: "Check for updates", category: "about", anchor: "updates", keywords: "version release" },
  {
    name: "Update channel",
    category: "about",
    anchor: "update-channel",
    keywords: "stable nightly beta",
    desktopOnly: true,
  },
  {
    name: "Download automatically",
    category: "about",
    anchor: "auto-download",
    keywords: "updates background",
    desktopOnly: true,
  },
  {
    name: "What's new",
    category: "about",
    anchor: "updates",
    keywords: "changelog releases",
    desktopOnly: true,
  },
  {
    name: "GitHub repository",
    category: "about",
    anchor: "github-repo",
    keywords: "source code issues about",
  },
  { name: "Privacy policy", category: "about", anchor: "privacy-policy", keywords: "about legal" },
  { name: "Terms of Service", category: "about", anchor: "terms", keywords: "about legal" },
  {
    name: "Third-party notices",
    category: "about",
    anchor: "third-party-notices",
    keywords: "licenses open source chromium about",
  },
  // Appearance
  { name: "Theme", category: "appearance", anchor: "theme", keywords: "palette colors" },
  { name: "Light or dark mode", category: "appearance", anchor: "theme", keywords: "system appearance" },
  { name: "Conversation text", category: "appearance", anchor: "text-size", keywords: "font size reading" },
  {
    name: "Window scale",
    category: "appearance",
    anchor: "window-scale",
    keywords: "zoom size",
    desktopOnly: true,
  },
  {
    name: "Window opacity",
    category: "appearance",
    anchor: "window-opacity",
    keywords: "glass vibrancy acrylic transparency",
    desktopOnly: true,
  },
  // Notifications
  {
    name: "Show notifications",
    category: "notifications",
    anchor: "show-notifications",
    keywords: "alerts push",
  },
  {
    name: "Count on the Dock icon",
    category: "notifications",
    anchor: "notification-badge",
    keywords: "badge taskbar unread",
    desktopOnly: true,
  },
  {
    name: "Notify me when",
    category: "notifications",
    anchor: "notify-when",
    keywords: "approvals finished failed limit alerts",
  },
  {
    name: "Notification sound",
    category: "notifications",
    anchor: "notification-sound",
    keywords: "audio play a sound chime",
    desktopOnly: true,
  },
  {
    name: "Cerium's own sounds",
    category: "notifications",
    anchor: "cue-sounds",
    keywords: "audio cues chimes",
    desktopOnly: true,
  },
  // Composer & dictation (in General)
  {
    name: "Send messages with",
    category: "general",
    anchor: "send-key",
    keywords: "enter ctrl enter newline keyboard composer",
  },
  {
    name: "Composer autocomplete",
    category: "general",
    anchor: "autocomplete",
    keywords: "tab suggestions next prompt",
  },
  {
    name: "Suggest with another harness",
    category: "general",
    anchor: "autocomplete-other-harnesses",
    keywords: "autocomplete suggestions devin antigravity grok privacy",
  },
  {
    name: "Attach long pastes as files",
    category: "general",
    anchor: "long-paste",
    keywords: "clipboard paste file composer",
  },
  {
    name: "Dictation language",
    category: "general",
    anchor: "dictation-language",
    keywords: "voice speech whisper microphone",
    dictationOnly: true,
  },
  {
    name: "Speech model",
    category: "general",
    anchor: "speech-model",
    keywords: "dictation voice whisper",
    dictationOnly: true,
  },
  // Shortcuts
  {
    name: "Keyboard shortcuts",
    category: "shortcuts",
    anchor: "shortcuts",
    keywords: "keybindings hotkeys rebind",
  },
  // Threads
  {
    name: "Work default model",
    category: "threads",
    anchor: "work-model",
    keywords: "default model reasoning effort speed",
  },
  {
    name: "Chat default model",
    category: "threads",
    anchor: "chat-model",
    keywords: "chat model reasoning effort speed",
  },
  {
    name: "Access",
    category: "threads",
    anchor: "access",
    keywords: "permissions auto full access read only ask",
  },
  {
    name: "Where work threads run",
    category: "threads",
    anchor: "workplace",
    keywords: "worktree local git branch",
  },
  {
    name: "Name new threads",
    category: "threads",
    anchor: "thread-titles",
    keywords: "titles auto title naming",
  },
  {
    name: "Inbox auto-archive cap",
    category: "threads",
    anchor: "inbox-cap",
    keywords: "archive limit inbox",
  },
  // Capabilities
  {
    name: "Advisor",
    category: "capabilities",
    anchor: "advisor",
    keywords: "advisor model second opinion stuck",
  },
  {
    name: "Pick effort automatically",
    category: "capabilities",
    anchor: "effort-router",
    keywords: "effort router auto",
  },
  {
    name: "Agents a lead starts",
    category: "capabilities",
    anchor: "effort-router-children",
    keywords: "effort router children subagents",
  },
  {
    name: "OpenRouter key",
    category: "capabilities",
    anchor: "openrouter-key",
    keywords: "effort router byok api key",
  },
  {
    name: "Let agents use this computer",
    category: "capabilities",
    anchor: "computer-use",
    keywords: "computer use desktop accessibility",
  },
  {
    name: "Mouse and keyboard",
    category: "capabilities",
    anchor: "computer-use-input",
    keywords: "computer use physical input pointer",
  },
  // Teams
  { name: "Teams", category: "teams", keywords: "role rosters multi-agent models" },
  // Prompts
  { name: "Saved prompts", category: "prompts", keywords: "slash commands / templates" },
  // Harnesses
  { name: "Installed CLIs", category: "harnesses", keywords: "claude codex cursor opencode devin sign-ins" },
  { name: "Harness sign-ins", category: "harnesses", keywords: "login auth providers" },
  // Projects
  {
    name: "Project scripts",
    category: "projects",
    tab: "scripts",
    anchor: "project-scripts",
    keywords: "setup run teardown actions cerium.toml",
  },
  {
    name: "Project instructions",
    category: "projects",
    tab: "instructions",
    anchor: "project-instructions",
    keywords: "agents.md claude.md sync canonical",
  },
  {
    name: "MCP servers",
    category: "projects",
    tab: "mcp",
    anchor: "mcp-servers",
    keywords: "server tools harness config",
  },
  {
    name: "Skills",
    category: "projects",
    tab: "skills",
    anchor: "skills",
    keywords: "harness skills folders",
  },
  // Usage
  {
    name: "Subscription limits",
    category: "usage",
    tab: "limits",
    anchor: "usage-limits",
    keywords: "quota meters plan free resets",
  },
  {
    name: "When a limit runs out",
    category: "usage",
    tab: "limits",
    anchor: "limit-policy",
    keywords: "wait resume pause stop limit policy",
  },
  {
    name: "Tokens & cost",
    category: "usage",
    tab: "tokens",
    anchor: "tokens-cost",
    keywords: "spend token usage chart breakdown",
  },
  // Integrations
  { name: "GitHub CLI", category: "integrations", anchor: "github", keywords: "gh pull requests issues git" },
  {
    name: "Show activity on Discord",
    category: "integrations",
    anchor: "discord",
    keywords: "discord rich presence status",
    desktopOnly: true,
    discordOnly: true,
  },
  {
    name: "Name the project on Discord",
    category: "integrations",
    anchor: "discord-project",
    keywords: "discord folder",
    desktopOnly: true,
    discordOnly: true,
  },
  {
    name: "External MCP",
    category: "integrations",
    anchor: "external-mcp",
    keywords: "remote mcp server address connected apps assistants",
  },
  {
    name: "Allow external MCP",
    category: "integrations",
    anchor: "remote-mcp-enabled",
    keywords: "remote mcp",
  },
  {
    name: "MCP server address",
    category: "integrations",
    anchor: "remote-mcp-address",
    keywords: "remote mcp connector url",
  },
  // Account
  { name: "Sign in & sign out", category: "account", keywords: "cerium account cloud relay" },
  {
    name: "Devices",
    category: "account",
    anchor: "devices",
    keywords: "device name computers phones rename remove",
  },
  {
    name: "Export synced data",
    category: "account",
    anchor: "export-data",
    keywords: "json download backup account",
  },
  { name: "Delete synced data", category: "account", anchor: "delete-data", keywords: "erase relay account" },
];

export const settingsIndex: ReadonlyArray<SettingIndexEntry> = rawIndex
  .filter(({ category }) => pages.some((each) => each.id === category))
  .filter(({ desktopOnly }) => desktop || !desktopOnly)
  .filter(({ dictationOnly }) => DICTATION || !dictationOnly);

/** The pages this window offers, which the command palette lists to jump to, each with its heading. */
export const settingsPages: ReadonlyArray<Page & { readonly group: string }> = groups.flatMap((group) =>
  group.pages.map((each) => ({ ...each, group: group.label })),
);

/** A page's name, as the narrow window's top bar shows it over the page. */
export const settingsLabel = (category: SettingsCategory) =>
  pages.find((each) => each.id === category)?.label ?? "Settings";

interface SettingsNavProps {
  readonly category: SettingsCategory;
  readonly onSelect: (category: SettingsCategory, jump?: SettingsJump) => void;
  /** Settings are showing: the current page takes focus, ready for the arrow keys. */
  readonly active: boolean;
  /** The narrow window's list of pages, each opening its page; its top bar has the way back. */
  readonly compact?: boolean;
}

const searchHits = (needle: string, discordAvailable: boolean): ReadonlyArray<SettingIndexEntry> => {
  if (needle === "") return [];
  const words = needle.split(/\s+/).filter((word) => word !== "");
  return settingsIndex.filter((entry) => {
    if (entry.discordOnly && !discordAvailable) return false;
    const haystack = `${entry.name} ${settingsLabel(entry.category)} ${entry.keywords ?? ""}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
};

/** The sidebar while settings are open: the search, and the pages under their headings. */
export function SettingsNav({ category, onSelect, active, compact = false }: SettingsNavProps) {
  const [query, setQuery] = useState("");
  const nav = useRef<HTMLElement>(null);
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (active) current.current?.focus();
  }, [active]);
  // Focus follows the selection when the arrow keys move it, and when a page's own link to another
  // one (its focused button gone with it) leaves focus nowhere.
  const followFocus = useEffectEvent(() => {
    const focused = document.activeElement;
    const lost = active && (focused === null || focused === document.body);
    if (lost || nav.current?.contains(focused)) current.current?.focus();
  });
  useEffect(() => followFocus(), [category]);

  // Arrow keys move between pages, across the headings, like a list of tabs; Home and End jump to either end.
  const index = pages.findIndex((each) => each.id === category);
  const target: Record<string, number> = {
    ArrowDown: (index + 1) % pages.length,
    ArrowUp: (index - 1 + pages.length) % pages.length,
    Home: 0,
    End: pages.length - 1,
  };

  const discordAvailable = useDiscordPresenceAvailable();
  const needle = query.trim().toLowerCase();
  const hits = searchHits(needle, discordAvailable);

  if (compact) {
    return (
      <div className="flex flex-col gap-4 px-3 pt-2 pb-6">
        <div className="overflow-hidden rounded-lg border border-line-subtle bg-surface-sunken">
          <SearchBar
            flush
            value={query}
            onChange={setQuery}
            placeholder="Search settings"
            label="Search all settings"
          />
        </div>
        {needle !== "" ? (
          hits.length === 0 ? (
            <p className="px-2 py-1.5 text-meta text-fg-tertiary">No settings match.</p>
          ) : (
            <div className="flex flex-col divide-y divide-line-subtle overflow-hidden rounded-xl bg-surface-raised">
              {hits.map((entry) => {
                const Icon = pages.find((each) => each.id === entry.category)?.icon ?? settingsGlyphs.general;
                return (
                  <Button
                    key={`${entry.category}:${entry.name}`}
                    onClick={() => {
                      setQuery("");
                      onSelect(entry.category, { tab: entry.tab, anchor: entry.anchor });
                    }}
                    className="flex min-h-12 items-center gap-3 px-3 py-2 text-left transition-colors active:bg-surface-active"
                  >
                    <Icon size={18} className="shrink-0 text-fg-tertiary" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-reading text-fg-primary">{entry.name}</span>
                      <span className="truncate text-meta text-fg-tertiary">
                        {settingsLabel(entry.category)}
                      </span>
                    </span>
                    <ChevronRight size={16} strokeWidth={1.75} className="text-fg-tertiary" />
                  </Button>
                );
              })}
            </div>
          )
        ) : (
          <nav aria-label="Settings" className="flex flex-col gap-5">
            {groups.map((group) => {
              const shown = group.pages.filter(({ id }) => id !== "shortcuts");
              if (shown.length === 0) return null;
              return (
                <section key={group.label} className="flex flex-col gap-1.5">
                  <h3 className="px-3 text-meta font-medium text-fg-tertiary">{group.label}</h3>
                  <div className="flex flex-col divide-y divide-line-subtle overflow-hidden rounded-xl bg-surface-raised">
                    {shown.map(({ id, label, description, icon: Icon }) => (
                      <Button
                        key={id}
                        onClick={() => onSelect(id)}
                        className="flex min-h-13 items-center gap-3 px-3 py-2 text-left transition-colors active:bg-surface-active"
                      >
                        <Icon size={18} className="shrink-0 text-fg-tertiary" />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="text-reading text-fg-primary">{label}</span>
                          <span className="truncate text-meta text-fg-tertiary">{description}</span>
                        </span>
                        <ChevronRight size={16} strokeWidth={1.75} className="text-fg-tertiary" />
                      </Button>
                    ))}
                  </div>
                </section>
              );
            })}
          </nav>
        )}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1 px-2 pt-1 pb-2 pl-3.5">
        <h2 className="text-reading font-semibold text-fg-primary max-md:text-[16px]">Settings</h2>
      </div>
      <div className="mx-2 mb-3 overflow-hidden rounded-lg border border-line-subtle bg-surface-sunken [&>div]:h-8 [&>div]:border-b-0 [&>div]:pl-2.5">
        <SearchBar
          value={query}
          onChange={setQuery}
          placeholder="Search settings"
          label="Search all settings"
        />
      </div>
      {needle !== "" ? (
        <div className="flex flex-1 flex-col gap-px overflow-y-auto px-2">
          {hits.length === 0 ? (
            <p className="px-2 py-1.5 text-meta text-fg-tertiary">No settings match.</p>
          ) : (
            hits.map((entry) => {
              const Icon = pages.find((each) => each.id === entry.category)?.icon ?? settingsGlyphs.general;
              return (
                <Button
                  key={`${entry.category}:${entry.name}`}
                  onClick={() => {
                    setQuery("");
                    onSelect(entry.category, { tab: entry.tab, anchor: entry.anchor });
                  }}
                  className="flex h-9 items-center gap-2.5 rounded-md px-2 text-left text-body text-fg-secondary transition-colors duration-150 hover:bg-surface-hover hover:text-fg-primary"
                >
                  <Icon size={16} className="shrink-0 text-fg-tertiary" />
                  <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                  <span className="shrink-0 text-meta text-fg-tertiary">{settingsLabel(entry.category)}</span>
                </Button>
              );
            })
          )}
        </div>
      ) : null}
      <nav
        ref={nav}
        aria-label="Settings"
        className={`relative isolate flex-1 flex-col gap-3.5 overflow-y-auto px-2 pb-4 ${needle === "" ? "flex" : "hidden"}`}
      >
        <SlidingHighlight within={nav} active={category} className="rounded-md bg-surface-selected" />
        {groups.map((group) =>
          group.pages.length === 0 ? null : (
            <div key={group.label} className="flex flex-col gap-px">
              <h3 className="flex h-6 items-center px-2 text-meta text-fg-tertiary">{group.label}</h3>
              {group.pages.map(({ id, label, icon: Icon }) => (
                <Button
                  key={id}
                  ref={id === category ? current : undefined}
                  {...(id === category ? { "data-highlight-active": "" } : {})}
                  onClick={() => onSelect(id)}
                  onKeyDown={(event) => {
                    const next = pages[target[event.key] ?? -1];
                    if (next === undefined) return;
                    event.preventDefault();
                    onSelect(next.id);
                  }}
                  // One stop for Tab: the open page, from which the arrow keys move.
                  tabIndex={id === category ? 0 : -1}
                  aria-current={id === category ? "page" : undefined}
                  // The ring is a hairline inside the row: the open page's row is already highlighted, and a
                  // full ring around that read as a heavy white box when settings took focus on opening.
                  className={`flex h-7.5 items-center gap-2.5 rounded-md px-2 text-left text-body transition-colors duration-150 focus-visible:outline-1 focus-visible:-outline-offset-1 ${
                    id === category
                      ? "text-fg-primary"
                      : "text-fg-secondary hover:bg-surface-hover hover:text-fg-primary"
                  }`}
                >
                  <Icon size={16} className={id === category ? "text-fg-primary" : "text-fg-tertiary"} />
                  {label}
                </Button>
              ))}
            </div>
          ),
        )}
      </nav>
    </div>
  );
}

/** The open page, filling the main panel. */
export function SettingsView({
  category,
  jump,
  jumpSeq,
  active,
  harnesses,
  onOpen,
  project,
}: {
  category: SettingsCategory;
  /** Optional tab or anchor from a search jump or deep link. */
  jump?: SettingsJump | undefined;
  jumpSeq?: number | undefined;
  /** The page is visible in the frame, including on a phone where it has its own pane. */
  active: boolean;
  /** Which harnesses can run, for the choices that depend on them. */
  harnesses: ReadonlyArray<HarnessIndicator>;
  /** Opens another page, for a page that points the way to one. */
  onOpen?: (category: SettingsCategory, jump?: SettingsJump) => void;
  /** The folder of the thread Settings was opened from, which the pages about a project open on. */
  project?: string | undefined;
}) {
  const [page, setPage] = useState({ category, active, enter: false });
  // The frame carries the page when its pane opens. Only changes within a visible pane settle in.
  if (page.category !== category || page.active !== active) {
    setPage({ category, active, enter: page.active && active && page.category !== category });
  }
  return (
    <SettingsPageContext
      value={{
        group: groupOf(category)?.label,
        enter: page.enter,
        anchor: jump?.anchor,
        anchorSeq: jumpSeq,
      }}
    >
      <SettingsProject value={project}>
        <SettingsContent
          key={category}
          category={category}
          tab={jump?.tab}
          tabSeq={jumpSeq}
          harnesses={harnesses}
          {...(onOpen ? { onOpen } : {})}
        />
      </SettingsProject>
    </SettingsPageContext>
  );
}

function SettingsContent({
  category,
  tab,
  tabSeq,
  harnesses,
  onOpen,
}: {
  category: SettingsCategory;
  tab?: string | undefined;
  tabSeq?: number | undefined;
  harnesses: ReadonlyArray<HarnessIndicator>;
  onOpen?: (category: SettingsCategory, jump?: SettingsJump) => void;
}) {
  const open = (to: SettingsCategory, next?: SettingsJump) =>
    onOpen ? { onOpen: () => onOpen(to, next) } : {};
  switch (category) {
    case "general":
      return <GeneralSettings harnesses={harnesses} />;
    case "appearance":
      return <AppearanceSettings />;
    case "notifications":
      return <NotificationSettings />;
    case "shortcuts":
      return <ShortcutsSettings />;
    case "about":
      return <AboutSettings />;
    case "threads":
      return <ThreadSettings harnesses={harnesses} {...open("harnesses")} />;
    case "capabilities":
      return <CapabilitiesSettings harnesses={harnesses} />;
    case "teams":
      return <TeamsSettings harnesses={harnesses} {...open("harnesses")} />;
    case "prompts":
      return <PromptSettings />;
    case "harnesses":
      return <HarnessSettings />;
    case "projects":
      return (
        <ProjectsSettings
          harnesses={harnesses}
          initialTab={tab}
          tabSeq={tabSeq}
          {...(onOpen ? { onOpenHarnesses: () => onOpen("harnesses") } : {})}
        />
      );
    case "usage":
      return (
        <UsageSettings
          harnesses={harnesses}
          initialTab={tab}
          tabSeq={tabSeq}
          {...(onOpen ? { onOpenHarnesses: () => onOpen("harnesses") } : {})}
        />
      );
    case "integrations":
      return <IntegrationsSettings {...(onOpen ? { onOpenAccount: () => onOpen("account") } : {})} />;
    case "account":
      return <AccountSettings />;
  }
}
