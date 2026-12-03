import { Combobox } from "@base-ui/react/combobox";
import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { type ModelInfo, type ModelSpeed, type ProviderId, type Team } from "@cerium/protocol";
import { useAtom, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { Check, ChevronDown, GitFork, Search, Star, Zap } from "lucide-react";
import { useState, type KeyboardEvent, type ReactNode } from "react";

import { usageRings, type UsageRing } from "../../app/railModel.ts";
import { usageAtom } from "../../backend/usage.ts";
import { ProviderLogo } from "../../components/ProviderLogo.tsx";
import { useMinute } from "../../lib/useMinute.ts";
import { ContextBar, contextLabel, ContextRing } from "../agents/ContextMeter.tsx";
import type { AgentContext } from "../agents/model.ts";
import { ScrollArea } from "../../components/ui/ScrollArea.tsx";
import { triggerClass } from "../../components/ui/Select.tsx";
import { Tooltip } from "../../components/ui/Tooltip.tsx";
import { keyLabel, primaryHeld } from "../../lib/keys.ts";
import { useShortcut } from "../../lib/shortcuts.ts";
import { settingsGlyphs } from "../settings/glyphs.tsx";
import { leftLabel, resetLabel } from "../settings/usageModel.ts";
import { roleTag, TeamBreakdown, TeamLogos } from "../teams/TeamParts.tsx";
import { roleModelLabel } from "../teams/teams.ts";
import { providerName } from "../threads/model.ts";
import { favoriteModelsAtom, toggleFavorite } from "./favorites.ts";
import { findModels, modelKey } from "./models.ts";
import {
  chipClass,
  chipEffortLabel,
  EffortLadder,
  offersChoice,
  offersSpeed,
  SeveralSwitch,
  LimitRow,
  SpeedMark,
  SpeedSwitch,
  type EffortChoice,
  type EffortPick,
  type SeveralChoice,
  type LimitChoice,
  type SpeedChoice,
} from "./Pickers.tsx";

// The model menu in the message box: a rail down its side holds the starred models and a tab per
// harness, a search spans every harness's models, and Ctrl and a digit picks one of the first ten
// rows. A panel on its other side picks the model's effort and speed, so the model, how hard it
// thinks and how fast it's served are one control. It picks one model, or several for multi agent,
// which its foot switches on.

/** What the model picker's trigger shows: the model in use, which the list may not offer any more. */
export interface ShownModel {
  readonly provider: ProviderId;
  readonly label: string;
  /** Its `modelKey`; absent when the list doesn't hold it. */
  readonly key?: string;
}

/** What the rail shows: the starred models, the user's teams, or one harness's. */
type Tab = ProviderId | "favorites" | "teams";

/** A team's row in the list, by its key. */
const TEAM_KEY = "team:";
const teamKey = (team: Pick<Team, "id">) => `${TEAM_KEY}${team.id}`;

/** The user's teams, which the menu offers in place of a single model, each starting one thread. */
export interface TeamChoice {
  readonly teams: ReadonlyArray<Team>;
  /** The id of the team picked; absent while a single model is. */
  readonly active?: string | undefined;
  /** Why a team can't start here, which greys it out; absent when it can. */
  readonly unready: (team: Team) => string | undefined;
  readonly onPick: (team: Team) => void;
}

/** A group of the menu's list, by `modelKey`: one harness's models, or the starred ones. */
interface ModelGroup {
  readonly value: Tab;
  readonly items: ReadonlyArray<string>;
}

/** What the menu offers when Cerium itself can pick the model instead of a fixed one. */
export interface AutomaticChoice {
  readonly on: boolean;
  /** The model Automatic currently resolves to, if any. */
  readonly model?: ShownModel | undefined;
  readonly hint: string;
  readonly onPick: () => void;
}

interface MenuProps {
  readonly models: ReadonlyArray<ModelInfo>;
  /** The harnesses to list, in order. With one there is no rail. */
  readonly providers: ReadonlyArray<ProviderId>;
  /** The harnesses that can run now; the others get a tab that says so, without models. */
  readonly available: ReadonlySet<ProviderId>;
  /** Said above the menu's foot. */
  readonly note?: string;
  readonly onUseWorktrees?: () => void;
  /** The effort the menu's foot picks; absent where there's none to pick. */
  readonly effort?: EffortChoice | undefined;
  /** The effort the trigger names after the model, whether it's picked here or not. */
  readonly effortShown?: EffortPick | undefined;
  /**
   * The speed the menu's foot picks, wherever one can be picked; its row shows for a model served at
   * more than one.
   */
  readonly speed?: SpeedChoice | undefined;
  /** The speed the trigger marks after the effort, past standard. */
  readonly speedShown?: ModelSpeed | undefined;
  /** Several models at once, switched on and off at the menu's foot; absent where it can't be. */
  readonly several?: SeveralChoice | undefined;
  /** What an open thread does when its harness's usage runs out; the menu's last row. */
  readonly limit?: LimitChoice | undefined;
  /** An Automatic choice pinned at the menu's foot, for settings that let Cerium pick a model. */
  readonly automatic?: AutomaticChoice | undefined;
  /** The user's teams, on a tab of their own; absent where a team can't be picked. */
  readonly teams?: TeamChoice | undefined;
  readonly side?: "top" | "bottom" | undefined;
  readonly align?: "start" | "end" | undefined;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}

/** The search, the rail's tab and the starred models, and the list they show. */
function useBrowse(
  { models, providers, available, open, onOpenChange, teams }: MenuProps,
  home: { readonly provider: ProviderId; readonly key?: string | undefined } | undefined,
) {
  // Always controlled: the box swaps a caller that holds the open state for one that doesn't.
  const [ownOpen, setOwnOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [favorites, setFavorites] = useAtom(favoriteModelsAtom);
  const visibleProviders = providers.filter((provider) => available.has(provider));
  const usage = AsyncResult.getOrElse(useAtomValue(usageAtom), () => undefined)?.usage ?? [];
  /** Each subscribed harness's tightest limit, which its models' rows draw on. */
  const limits = new Map(
    usageRings(usage, new Set(visibleProviders)).map((ring) => [ring.provider, ring] as const),
  );
  const listed = models.filter((model) => visibleProviders.includes(model.provider));
  const byKey = new Map(listed.map((model) => [modelKey(model), model]));
  const starred = favorites.filter((key) => byKey.has(key));
  const railed = visibleProviders.length > 1 || teams !== undefined;
  const teamsById = new Map((teams?.teams ?? []).map((team) => [teamKey(team), team]));
  const teamGroup = (list: ReadonlyArray<Team>): ReadonlyArray<ModelGroup> =>
    list.length === 0 ? [] : [{ value: "teams", items: list.map(teamKey) }];
  /** The tab picked since the menu opened; until then the starred models when they hold the one in
   * use, else its harness. */
  const [picked, setPicked] = useState<Tab>();
  /** The team the pointer or keyboard was last on, which the side shows. */
  const [pointed, setPointed] = useState<string>();
  const activePicked =
    picked === "favorites" || picked === "teams" || (picked !== undefined && available.has(picked))
      ? picked
      : undefined;
  const homeProvider = home?.provider && available.has(home.provider) ? home.provider : undefined;
  const tab: Tab | undefined =
    activePicked ??
    (teams?.active !== undefined ? "teams" : undefined) ??
    (railed && home?.key !== undefined && starred.includes(home.key) ? "favorites" : homeProvider) ??
    visibleProviders[0];
  const grouped = (list: ReadonlyArray<ModelInfo>): ReadonlyArray<ModelGroup> =>
    visibleProviders.flatMap((provider) => {
      const items = list.filter((model) => model.provider === provider).map(modelKey);
      return items.length === 0 ? [] : [{ value: provider, items }];
    });
  const searching = query.trim() !== "";
  // A search spans every harness; otherwise the list is the tab's.
  const needle = query.trim().toLowerCase();
  const shown: ReadonlyArray<ModelGroup> = searching
    ? [
        ...teamGroup(
          (teams?.teams ?? []).filter(
            (team) =>
              team.name.toLowerCase().includes(needle) ||
              team.roles.some((role) => role.name.toLowerCase().includes(needle)),
          ),
        ),
        ...grouped(findModels(listed, query)),
      ]
    : tab === "teams"
      ? teamGroup(teams?.teams ?? [])
      : tab === "favorites"
        ? starred.length === 0
          ? []
          : [{ value: "favorites", items: starred }]
        : grouped(listed).filter((group) => group.value === tab);
  return {
    open: open ?? ownOpen,
    setOpen: (next: boolean) => {
      setOwnOpen(next);
      onOpenChange?.(next);
    },
    query,
    setQuery,
    tab,
    setTab: setPicked,
    searching,
    railed,
    visibleProviders,
    byKey,
    teamsById,
    pointed: pointed === undefined ? undefined : teamsById.get(pointed),
    setPointed,
    groups: [...teamGroup(teams?.teams ?? []), ...grouped(listed)],
    shown,
    /** The rows in the order shown: Ctrl 1 to 9 pick the first nine, Ctrl 0 the tenth. */
    order: shown.flatMap((group) => group.items),
    /** Whether the rows mix harnesses, so each carries its harness's mark. */
    mixed: railed && (searching || tab === "favorites"),
    teams,
    limits,
    favorites,
    toggleFavorite: (key: string) => setFavorites(toggleFavorite(favorites, key)),
    /** Back to the default tab, with nothing typed, for the next time it opens. */
    reset: () => {
      setQuery("");
      setPicked(undefined);
      setPointed(undefined);
    },
  };
}

type Browse = ReturnType<typeof useBrowse>;

/**
 * Picks one model. A pick keeps the menu open on its speed and effort rows, for those next; picking
 * the effort, or the model in use again, closes it, as does the speed of a model without efforts.
 */
export function ModelPicker({
  shown,
  onPick,
  leaves,
  context,
  onCompact,
  variant = "chip",
  ariaLabel,
  placeholder = "Finding models…",
  ...menu
}: MenuProps & {
  /** Undefined while no harness has listed a model yet. */
  readonly shown: ShownModel | undefined;
  readonly onPick: (model: ModelInfo) => void;
  /** A pick that goes on elsewhere, such as a dialog that confirms it, which closes the menu. */
  readonly leaves?: (model: ModelInfo) => boolean;
  /** An open thread's lead's context, as its harness last measured it. */
  readonly context?: AgentContext | undefined;
  /** Asks the lead's harness to compact its conversation; absent where it can't now. */
  readonly onCompact?: (() => void) | undefined;
  /** `chip` is the composer's pill; `select` matches settings dropdown triggers. */
  readonly variant?: "chip" | "select" | undefined;
  readonly ariaLabel?: string | undefined;
  readonly placeholder?: string | undefined;
}) {
  const automaticOn = menu.automatic?.on === true;
  const home = automaticOn ? menu.automatic?.model && { provider: menu.automatic.model.provider } : shown;
  const browse = useBrowse(menu, home);
  const modelShortcut = useShortcut("open-model-picker");
  const activeTeam = menu.teams?.teams.find((team) => team.id === menu.teams?.active);
  const pick = (key: string | null) => {
    const team = key === null ? undefined : browse.teamsById.get(key);
    if (team !== undefined) {
      browse.setOpen(false);
      if (team.id !== activeTeam?.id) menu.teams?.onPick(team);
      return;
    }
    const picked = key === null ? undefined : browse.byKey.get(key);
    if (picked === undefined) return;
    // The model in use again, or one with neither efforts nor speeds to pick from, ends the choice.
    const same = !automaticOn && activeTeam === undefined && key === shown?.key;
    const efforts = menu.effort !== undefined && picked.efforts.length > 1;
    // The speed row follows the model picked, wherever speeds can be picked at all.
    const speeds = menu.speed !== undefined && (picked.speeds?.length ?? 0) > 1;
    if (same || (!efforts && !speeds) || leaves?.(picked) === true) browse.setOpen(false);
    if (!same) onPick(picked);
  };
  const trigger = (
    <Combobox.Trigger
      aria-label={
        activeTeam ? `Team: ${activeTeam.name}` : (ariaLabel ?? (shown ? `Model: ${shown.label}` : "Model"))
      }
      className={`${variant === "select" ? triggerClass : chipClass} min-w-0`}
    >
      {activeTeam ? (
        <>
          <TeamLogos team={activeTeam} max={3} />
          <span className="truncate font-medium text-fg-primary max-[22.5rem]:hidden">{activeTeam.name}</span>
          <span className="shrink-0 text-fg-tertiary tabular-nums max-md:hidden">
            {activeTeam.roles.length} roles
          </span>
        </>
      ) : automaticOn ? (
        <>
          {menu.automatic?.model ? <ProviderLogo provider={menu.automatic.model.provider} size={13} /> : null}
          <span className={variant === "chip" ? "truncate font-medium text-fg-primary" : "truncate"}>
            Automatic
          </span>
          {menu.automatic?.model ? (
            <span className="truncate text-fg-tertiary">{menu.automatic.model.label}</span>
          ) : null}
        </>
      ) : shown ? (
        <>
          <ProviderLogo provider={shown.provider} size={13} />
          <span
            className={
              variant === "chip" ? "truncate font-medium text-fg-primary max-[22.5rem]:hidden" : "truncate"
            }
          >
            {shown.label}
          </span>
          {variant === "chip" ? (
            /* A phone's line is the message's first: the chip keeps the model, and the menu has the rest. */
            <span className="contents max-md:hidden">
              <EffortTrail effort={menu.effortShown} />
              <SpeedMark speed={menu.speedShown} />
              <ContextRing context={context} />
            </span>
          ) : (
            <>
              <EffortTrail effort={menu.effortShown} />
              <SpeedMark speed={menu.speedShown} />
            </>
          )}
        </>
      ) : (
        <span className="text-fg-tertiary">{placeholder}</span>
      )}
      {variant === "select" ? (
        <ChevronDown size={12} strokeWidth={2} className="shrink-0 text-fg-tertiary" />
      ) : null}
    </Combobox.Trigger>
  );
  return (
    <Combobox.Root<string, false, ModelGroup>
      items={browse.groups}
      filteredItems={browse.shown}
      value={activeTeam ? teamKey(activeTeam) : automaticOn ? null : (shown?.key ?? null)}
      onValueChange={pick}
      inputValue={browse.query}
      onInputValueChange={(value, details) => {
        // Picking would put the model's name in the search as the menu closes.
        if (!details.isItemPress) browse.setQuery(value);
      }}
      open={browse.open}
      onOpenChange={(open, details) => {
        // The pick itself says whether the menu stays open for the effort (`pick`).
        if (!open && details.reason === "item-press") details.cancel();
        else browse.setOpen(open);
      }}
      onOpenChangeComplete={(open) => {
        if (!open) browse.reset();
      }}
      onItemHighlighted={(key) => {
        if (key !== undefined && browse.teamsById.has(key)) browse.setPointed(key);
      }}
      autoHighlight
    >
      {/* The same tree with or without a reading, so the menu keeps its anchor as one arrives. */}
      {variant === "chip" ? (
        <Tooltip
          label={
            activeTeam ? (
              <TeamBreakdown team={activeTeam} models={menu.models} />
            ) : context ? (
              contextLabel(context)
            ) : (
              "Open model picker"
            )
          }
          {...(activeTeam ? { wide: true } : { shortcut: modelShortcut })}
          side="top"
          disabled={browse.open}
        >
          {trigger}
        </Tooltip>
      ) : (
        trigger
      )}
      <MenuPopup
        {...menu}
        browse={browse}
        label={shown?.label}
        onShortcut={(key) => {
          pick(key);
          browse.setOpen(false);
        }}
        count={
          context || onCompact ? (
            <>
              {context ? <ContextBar context={context} /> : null}
              {onCompact ? (
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    browse.setOpen(false);
                    onCompact();
                  }}
                  className="-my-0.5 ml-auto shrink-0 rounded-md px-1.5 py-0.5 text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg-primary"
                >
                  Compact
                </button>
              ) : null}
            </>
          ) : undefined
        }
      />
    </Combobox.Root>
  );
}

/**
 * Multi agent: picks the models a new thread's first message goes to, a thread each, side by side.
 * At least one stays picked, and no more than `max`; switching several off at the foot goes back to
 * the first one picked.
 */
export function ModelsPicker({
  chosen,
  max,
  onPick,
  ...menu
}: MenuProps & {
  /** The models picked, in the order picked. */
  readonly chosen: ReadonlyArray<ModelInfo>;
  readonly max: number;
  readonly onPick: (keys: ReadonlyArray<string>) => void;
}) {
  const keys = chosen.map(modelKey);
  const browse = useBrowse(menu, chosen[0] && { provider: chosen[0].provider, key: keys[0] });
  const modelShortcut = useShortcut("open-model-picker");
  const label =
    chosen.length === 1 ? chosen[0]!.label : chosen.length === 0 ? "Pick models" : `${chosen.length} models`;
  const pick = (next: ReadonlyArray<string>) => {
    // Kept in the order picked: the first goes on the left.
    const ordered = [
      ...keys.filter((key) => next.includes(key)),
      ...next.filter((key) => !keys.includes(key)),
    ];
    if (ordered.length > 0 && ordered.length <= max) onPick(ordered);
  };
  return (
    <Combobox.Root<string, true, ModelGroup>
      multiple
      items={browse.groups}
      filteredItems={browse.shown}
      value={keys}
      onValueChange={pick}
      inputValue={browse.query}
      onInputValueChange={(value, details) => {
        // Keeps the search after a pick, so several of its matches can be picked in a row.
        if (!details.isItemPress) browse.setQuery(value);
      }}
      open={browse.open}
      onOpenChange={browse.setOpen}
      onOpenChangeComplete={(open) => {
        if (!open) browse.reset();
      }}
      autoHighlight
    >
      <Tooltip label="Open model picker" shortcut={modelShortcut} side="top" disabled={browse.open}>
        <Combobox.Trigger aria-label="Models" className={`${chipClass} min-w-0`}>
          {chosen.length > 0 ? (
            // Each harness among them once.
            <span className="flex items-center gap-1">
              {[...new Set(chosen.map((model) => model.provider))].map((provider) => (
                <ProviderLogo key={provider} provider={provider} size={13} />
              ))}
            </span>
          ) : null}
          <span className="truncate font-medium text-fg-primary">{label}</span>
          <span className="contents max-md:hidden">
            <EffortTrail effort={menu.effortShown} />
            <SpeedMark speed={menu.speedShown} />
          </span>
        </Combobox.Trigger>
      </Tooltip>
      <MenuPopup
        {...menu}
        browse={browse}
        label={chosen.length === 1 ? chosen[0]!.label : "each"}
        multiple
        full={keys.length >= max}
        chosen={keys}
        onShortcut={(key) => pick(keys.includes(key) ? keys.filter((each) => each !== key) : [...keys, key])}
        picked={{ picked: keys.length, max }}
      />
    </Combobox.Root>
  );
}

/** The effort the trigger names after the model. */
function EffortTrail({ effort }: { readonly effort: EffortPick | undefined }) {
  return effort ? <span className="shrink-0 text-fg-tertiary">{chipEffortLabel[effort]}</span> : null;
}

function MenuPopup({
  available,
  models,
  note,
  onUseWorktrees,
  effort,
  speed,
  limit,
  automatic,
  side = "top",
  align = "start",
  label,
  browse,
  multiple = false,
  full = false,
  chosen,
  several,
  onShortcut,
  count,
  picked,
}: MenuProps & {
  readonly browse: Browse;
  /** The model the effort row names. */
  readonly label?: string | undefined;
  readonly multiple?: boolean;
  /** No more can be chosen: the rows not chosen yet wait. */
  readonly full?: boolean;
  readonly chosen?: ReadonlyArray<string>;
  /** Picks, or in multi agent flips, the row a Ctrl digit names. */
  readonly onShortcut: (key: string) => void;
  /** An open thread's context and compacting, at the menu's foot. */
  readonly count?: ReactNode;
  /** Multi agent's count, beside its switch at the menu's foot. */
  readonly picked?: { readonly picked: number; readonly max: number };
}) {
  const tabs: ReadonlyArray<Tab> = [
    "favorites",
    ...(browse.teams ? (["teams"] as const) : []),
    ...browse.visibleProviders,
  ];
  const waits = (key: string) => full && chosen?.includes(key) !== true;
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Ctrl and a digit picks a row, before the window's own Ctrl digits (the sidebar's) see it.
    const digit = /^Digit(\d)$/.exec(event.code)?.[1];
    if (digit !== undefined && primaryHeld(event) && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      const key = browse.order[digit === "0" ? 9 : Number(digit) - 1];
      if (key !== undefined && !waits(key)) onShortcut(key);
      return;
    }
    // Alt and left or right steps the effort, wherever the search's caret is.
    if (event.altKey && (event.key === "ArrowLeft" || event.key === "ArrowRight") && offersChoice(effort)) {
      event.preventDefault();
      const steps = effort.levels;
      const at = steps.indexOf(effort.value) + (event.key === "ArrowLeft" ? -1 : 1);
      const next = steps[Math.max(0, Math.min(steps.length - 1, at))];
      if (next !== undefined && next !== effort.value) effort.onPick(next);
      return;
    }
    // Left and right in an empty search move along the rail.
    if (!browse.railed || browse.query !== "" || (event.key !== "ArrowLeft" && event.key !== "ArrowRight"))
      return;
    event.preventDefault();
    const at = tabs.indexOf(browse.tab ?? "favorites");
    const step = event.key === "ArrowLeft" ? -1 : 1;
    browse.setTab(tabs[(at + step + tabs.length) % tabs.length]);
  };
  const empty = browse.searching
    ? "No model matches."
    : browse.tab === "teams"
      ? "No teams yet. Make one in Settings → Teams."
      : browse.tab === "favorites"
        ? "Star a model to keep it here"
        : browse.visibleProviders.length === 0
          ? "No harness is enabled. Turn one on in Settings → Harnesses."
          : "No models listed yet.";
  const tunes = offersChoice(effort) || offersSpeed(speed);
  // On the Teams tab the side shows the team in place of the model's effort and speed.
  const teamSide =
    browse.teams && browse.tab === "teams" && !browse.searching
      ? (browse.pointed ??
        browse.teams.teams.find((team) => team.id === browse.teams?.active) ??
        browse.teams.teams[0] ??
        null)
      : undefined;
  const wide = teamSide !== undefined || tunes;
  // With a rail or a side panel the menu keeps one height, so switching tab or model doesn't move it.
  // On a phone that height is what fits above the message box, under the status bar: the rail and the
  // list scroll inside it rather than stretching it off the top of the screen, as the keyboard would.
  const fixed = browse.railed || tunes;
  return (
    <Combobox.Portal>
      <Combobox.Positioner side={side} align={align} sideOffset={6} className="z-50 outline-none">
        <Combobox.Popup
          aria-label="Models"
          className={`flex max-w-(--available-width) origin-(--transform-origin) overflow-hidden rounded-xl border border-line-subtle bg-surface-overlay text-fg-primary shadow-overlay backdrop-blur-2xl transition-[opacity,scale] duration-150 ease-out-soft outline-none data-ending-style:scale-[0.97] data-ending-style:opacity-0 data-starting-style:scale-[0.97] data-starting-style:opacity-0 ${wide ? "w-[39rem]" : "w-[27rem]"} ${fixed ? "h-[min(30rem,calc(var(--available-height)-env(safe-area-inset-top)-0.5rem))] md:h-[min(24.5rem,calc(var(--available-height)-0.5rem))]" : "max-md:max-h-[calc(var(--available-height)-env(safe-area-inset-top)-0.5rem)]"}`}
        >
          {browse.railed ? <Rail tabs={tabs} available={available} browse={browse} /> : null}
          <div className="flex min-w-0 flex-1 max-md:min-h-0 max-md:flex-col">
            {/* On a phone the list keeps room for a few rows; the panel under it scrolls first. */}
            <div className="flex min-w-0 flex-1 flex-col max-md:min-h-48">
              <div className="mx-2.5 flex h-10 shrink-0 items-center gap-2 border-b border-line-subtle transition-colors focus-within:border-accent">
                <Search size={13} strokeWidth={1.75} className="shrink-0 text-fg-tertiary" />
                <Combobox.Input
                  placeholder="Search models"
                  aria-label="Search models"
                  onKeyDown={onKeyDown}
                  className="h-full min-w-0 flex-1 bg-transparent text-body text-fg-primary outline-none placeholder:text-fg-tertiary max-md:text-[15px]"
                />
              </div>
              {!browse.searching &&
              browse.tab !== undefined &&
              browse.limits.has(browse.tab as ProviderId) ? (
                <HarnessLimit ring={browse.limits.get(browse.tab as ProviderId)!} />
              ) : null}
              <ScrollArea
                className={fixed ? "flex-1" : ""}
                viewportClassName={`scroll-py-1 ${fixed ? "" : "max-h-[min(17rem,calc(var(--available-height)-4rem))]"}`}
              >
                <Combobox.Empty>
                  <p className="px-3 py-5 text-center text-meta leading-relaxed text-fg-tertiary">{empty}</p>
                </Combobox.Empty>
                <Combobox.List className="p-1.5 empty:p-0">
                  {(group: ModelGroup) => (
                    <Combobox.Group key={group.value} items={group.items}>
                      <Combobox.Collection>
                        {(key: string) => {
                          const team = browse.teamsById.get(key);
                          if (team !== undefined) {
                            return <TeamRow key={key} team={team} browse={browse} />;
                          }
                          const model = browse.byKey.get(key);
                          const at = browse.order.indexOf(key);
                          return model ? (
                            <ModelRow
                              key={key}
                              model={model}
                              browse={browse}
                              multiple={multiple}
                              disabled={waits(key)}
                              {...(at >= 0 && at < 10 ? { shortcut: `Ctrl ${(at + 1) % 10}` } : {})}
                            />
                          ) : null;
                        }}
                      </Combobox.Collection>
                    </Combobox.Group>
                  )}
                </Combobox.List>
              </ScrollArea>
              {note ? (
                <p className="border-t border-line-subtle px-3 py-1.5 text-caption leading-relaxed text-fg-tertiary max-md:text-[13px]">
                  {note}
                  {onUseWorktrees ? (
                    <>
                      {" "}
                      <button
                        type="button"
                        onClick={() => {
                          browse.setOpen(false);
                          onUseWorktrees();
                        }}
                        className="inline-flex items-center gap-1 rounded font-medium whitespace-nowrap text-fg-primary underline decoration-fg-tertiary underline-offset-2 transition-colors hover:decoration-fg-primary focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:outline-none"
                      >
                        <GitFork size={11} strokeWidth={2} aria-hidden className="shrink-0" />
                        Use worktrees
                      </button>
                    </>
                  ) : null}
                </p>
              ) : null}
              {count ? (
                <div className="flex h-9 shrink-0 items-center gap-2 border-t border-line-subtle px-3 text-caption text-fg-tertiary">
                  {count}
                </div>
              ) : null}
              {automatic ? (
                <AutomaticRow
                  choice={automatic}
                  onPick={() => {
                    if (!automatic.on) automatic.onPick();
                    browse.setOpen(false);
                  }}
                />
              ) : null}
              {several ? <SeveralSwitch choice={several} count={picked} /> : null}
              {limit ? <LimitRow choice={limit} /> : null}
            </div>
            {/* How hard and how fast the model picked runs: beside the list, or under it on a phone. */}
            {teamSide !== undefined ? (
              <TeamSide team={teamSide} models={models} />
            ) : tunes ? (
              <div className="flex w-52 shrink-0 flex-col overflow-y-auto overscroll-contain border-l border-line-subtle bg-surface-sunken/40 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-md:w-auto max-md:shrink max-md:border-t max-md:border-l-0">
                {offersChoice(effort) ? (
                  <EffortLadder
                    choice={{
                      ...effort,
                      // An effort picked here finishes the choice the model began.
                      onPick: (next) => {
                        effort.onPick(next);
                        if (!multiple) browse.setOpen(false);
                      },
                    }}
                    model={label ?? "it"}
                  />
                ) : null}
                {offersSpeed(speed) ? (
                  <SpeedSwitch
                    choice={{
                      ...speed,
                      // A model without an effort to pick is done with its speed.
                      onPick: (next) => {
                        speed.onPick(next);
                        if (!multiple && !offersChoice(effort)) browse.setOpen(false);
                      },
                    }}
                    model={label ?? "it"}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        </Combobox.Popup>
      </Combobox.Positioner>
    </Combobox.Portal>
  );
}

/**
 * The Teams tab's side, where a model's effort and speed would be: the team the pointer is on, else
 * the one picked or the first, role by role; or what a team is, with none.
 */
function TeamSide({
  team,
  models,
}: {
  readonly team: Team | null;
  readonly models: ReadonlyArray<ModelInfo>;
}) {
  const hint = "One thread, one checkout";
  return (
    <div className="flex w-52 shrink-0 flex-col gap-1.5 overflow-y-auto overscroll-contain border-l border-line-subtle bg-surface-sunken/40 px-2 pt-2.5 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-md:w-auto max-md:shrink max-md:border-t max-md:border-l-0">
      {team === null ? (
        <p className="px-1.5 text-caption leading-relaxed text-fg-tertiary">
          A team gives each kind of work its own model. Make one in Settings → Teams.
        </p>
      ) : (
        <>
          <span className="truncate px-1.5 text-caption font-medium text-fg-tertiary select-none">
            {team.name}
          </span>
          <ul className="flex flex-col gap-px">
            {team.roles.map((role) => {
              const tag = roleTag(team, role);
              return (
                <li key={role.id} className="flex min-w-0 flex-col gap-0.5 rounded-md px-1.5 py-1">
                  <span className="flex min-w-0 items-baseline gap-2 text-meta text-fg-primary">
                    <span className="min-w-0 flex-1 truncate">{role.name}</span>
                    {tag ? <span className="shrink-0 text-caption text-fg-tertiary">{tag}</span> : null}
                  </span>
                  <span className="flex min-w-0 items-center gap-1.5 text-caption text-fg-tertiary">
                    <ProviderLogo provider={role.provider} size={11} />
                    <span className="truncate">{roleModelLabel(models, role)}</span>
                  </span>
                </li>
              );
            })}
          </ul>
          <span className="mt-auto truncate px-1.5 pt-1 text-caption text-fg-tertiary select-none">
            {hint}
          </span>
        </>
      )}
    </div>
  );
}

function AutomaticRow({ choice, onPick }: { readonly choice: AutomaticChoice; readonly onPick: () => void }) {
  return (
    <button
      type="button"
      onMouseDown={(event) => event.preventDefault()}
      onClick={onPick}
      aria-pressed={choice.on}
      className={`flex w-full shrink-0 cursor-default items-center gap-2 border-t border-line-subtle px-3 py-2 text-left transition-colors outline-none select-none hover:bg-surface-hover focus-visible:bg-surface-hover ${
        choice.on ? "bg-surface-selected/60 text-fg-primary" : "text-fg-secondary hover:text-fg-primary"
      }`}
    >
      <Zap size={13} strokeWidth={1.75} className="shrink-0 text-fg-tertiary" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-1.5 text-body leading-tight">
          <span className={choice.on ? "font-medium text-fg-primary" : ""}>Automatic</span>
          {choice.model ? (
            <span className="truncate text-meta text-fg-tertiary">{choice.model.label}</span>
          ) : null}
        </span>
        <span className="truncate text-caption text-fg-tertiary">{choice.hint}</span>
      </span>
      {choice.on ? <Check size={13} strokeWidth={2.25} className="shrink-0 text-fg-secondary" /> : null}
    </button>
  );
}

/** The menu's side: the starred models, then a tab per harness. One that can't run is dimmed but
 * still opens, to say so. */
function Rail({
  tabs,
  available,
  browse,
}: {
  readonly tabs: ReadonlyArray<Tab>;
  readonly available: ReadonlySet<ProviderId>;
  readonly browse: Browse;
}) {
  return (
    <ToggleGroup
      // While searching, the results span every harness, so none is the tab.
      value={browse.searching || browse.tab === undefined ? [] : [browse.tab]}
      onValueChange={(value) => {
        const next = value[0] as Tab | undefined;
        if (next === undefined) return;
        browse.setTab(next);
        browse.setQuery("");
      }}
      orientation="vertical"
      aria-label="Harness"
      className="flex w-12 shrink-0 flex-col items-center gap-1 overflow-x-hidden overflow-y-auto border-r border-line-subtle bg-surface-sunken/40 py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-md:w-13"
    >
      {tabs.map((tab) => (
        <Tooltip key={tab} label={railLabel(tab)} side="right">
          <Toggle
            value={tab}
            aria-label={railLabel(tab)}
            // The search keeps focus, so typing and the arrow keys carry on after a click.
            onMouseDown={(event) => event.preventDefault()}
            className="relative grid size-8 shrink-0 place-items-center rounded-md text-fg-tertiary transition-colors select-none after:absolute after:inset-y-2 after:-right-2 after:w-0.5 after:rounded-full after:bg-accent after:opacity-0 after:transition-opacity hover:bg-surface-hover hover:text-fg-secondary data-pressed:bg-surface-selected data-pressed:text-fg-primary data-pressed:after:opacity-100 max-md:size-10 max-md:after:-right-1.5"
          >
            {tab === "favorites" ? (
              <Star size={15} strokeWidth={1.75} className="fill-current" />
            ) : tab === "teams" ? (
              <settingsGlyphs.teams size={16} strokeWidth={1.75} />
            ) : (
              <ProviderLogo
                provider={tab}
                size={16}
                {...(available.has(tab) ? {} : { className: "opacity-35 grayscale" })}
              />
            )}
          </Toggle>
        </Tooltip>
      ))}
    </ToggleGroup>
  );
}

const railLabel = (tab: Tab) =>
  tab === "favorites" ? "Favorites" : tab === "teams" ? "Teams" : providerName[tab];

/**
 * A team in the list, drawn as a model's row is: its name, and its harnesses' marks where a model
 * would name its shortcut. A team that can't start here says why in their place.
 */
function TeamRow({ team, browse }: { readonly team: Team; readonly browse: Browse }) {
  const unready = browse.teams?.unready(team);
  return (
    <Combobox.Item
      value={teamKey(team)}
      disabled={unready !== undefined}
      className="group/item flex h-8 cursor-default items-center gap-2 rounded-md pr-2 pl-2 text-body text-fg-secondary outline-none select-none data-disabled:opacity-40 data-highlighted:bg-surface-hover data-highlighted:text-fg-primary data-selected:text-fg-primary max-md:h-11 max-md:text-[15px]"
    >
      <span className="min-w-0 flex-1 truncate group-data-selected/item:font-medium">{team.name}</span>
      <Combobox.ItemIndicator className="shrink-0 text-fg-secondary">
        <Check size={13} strokeWidth={2.25} />
      </Combobox.ItemIndicator>
      {unready ? (
        <span className="shrink-0 text-caption text-fg-tertiary">{unready}</span>
      ) : (
        <span className="opacity-70 transition-opacity group-data-highlighted/item:opacity-100 group-data-selected/item:opacity-100">
          <TeamLogos team={team} size={12} />
        </span>
      )}
    </Combobox.Item>
  );
}

/** Under this much left, a limit is worth the eye where it's otherwise only in the header. */
const LOW_LIMIT = 25;

/** The tab's harness's tightest limit, over its models: what's left of it and when it resets. */
function HarnessLimit({ ring }: { readonly ring: UsageRing }) {
  const now = useMinute();
  const meter = ring.meters.find((each) => each.label === ring.label);
  const low = ring.left < LOW_LIMIT;
  return (
    <p className="mx-2.5 mt-1.5 flex min-w-0 items-center gap-2 text-caption text-fg-tertiary tabular-nums max-md:text-[13px]">
      <span className="h-1 w-10 shrink-0 overflow-hidden rounded-full bg-line-strong">
        <span
          className={`block h-full rounded-full ${low ? "bg-attention" : "bg-fg-tertiary"}`}
          style={{ width: `${Math.max(ring.left, 2)}%` }}
        />
      </span>
      <span className="min-w-0 truncate">
        {ring.label} ·{" "}
        <span className={low ? "text-attention-text" : "text-fg-secondary"}>
          {meter ? leftLabel(meter) : `${Math.round(ring.left)}% left`}
        </span>
        {meter?.resetsAt === undefined ? null : <> · {resetLabel(meter.resetsAt, now, meter.resetDayOnly)}</>}
      </span>
    </p>
  );
}

function ModelRow({
  model,
  browse,
  multiple,
  disabled,
  shortcut,
}: {
  readonly model: ModelInfo;
  readonly browse: Browse;
  readonly multiple: boolean;
  readonly disabled: boolean;
  /** The Ctrl digit that picks it, among the first ten rows. */
  readonly shortcut?: string;
}) {
  const key = modelKey(model);
  const starred = browse.favorites.includes(key);
  const limit = browse.limits.get(model.provider);
  return (
    // The star sits beside the row rather than in it: a click on it stars, and doesn't pick.
    <div className="group/row relative">
      <Combobox.Item
        value={key}
        disabled={disabled}
        className={`group/item flex cursor-default items-center gap-2 rounded-md pr-9 pl-2 text-body text-fg-secondary outline-none select-none data-disabled:opacity-40 data-highlighted:bg-surface-hover data-highlighted:text-fg-primary data-selected:text-fg-primary max-md:text-[15px] ${model.description ? "min-h-8 py-1.5 max-md:min-h-11" : "h-8 max-md:h-11"}`}
      >
        {multiple ? (
          <span className="grid size-3.5 shrink-0 place-items-center rounded-[4px] border border-line-strong text-accent-fg transition-colors group-data-selected/item:border-accent group-data-selected/item:bg-accent">
            <Combobox.ItemIndicator>
              <Check size={10} strokeWidth={3} />
            </Combobox.ItemIndicator>
          </span>
        ) : null}
        {browse.mixed ? <ProviderLogo provider={model.provider} size={13} /> : null}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate group-data-selected/item:font-medium">{model.label}</span>
          {model.description ? (
            <span className="truncate text-caption text-fg-tertiary max-md:text-[13px]">
              {model.description}
            </span>
          ) : null}
        </span>
        {/* Where the rows mix harnesses, one running low says so on its own row. */}
        {browse.mixed && (limit?.left ?? 100) < LOW_LIMIT ? (
          <span className="shrink-0 text-caption text-attention-text tabular-nums">
            {Math.round(limit!.left)}% left
          </span>
        ) : null}
        {multiple ? null : (
          <Combobox.ItemIndicator className="shrink-0 text-fg-secondary">
            <Check size={13} strokeWidth={2.25} />
          </Combobox.ItemIndicator>
        )}
        {/* Only the row the keyboard or pointer is on names its shortcut, so the list stays quiet. */}
        {shortcut ? (
          <kbd className="hidden shrink-0 rounded-[5px] bg-surface-sunken px-1.5 py-0.5 font-sans text-caption text-fg-tertiary tabular-nums md:group-data-highlighted/item:inline">
            {keyLabel(shortcut)}
          </kbd>
        ) : null}
      </Combobox.Item>
      <button
        type="button"
        tabIndex={-1}
        aria-label={starred ? `Unstar ${model.label}` : `Star ${model.label}`}
        aria-pressed={starred}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => browse.toggleFavorite(key)}
        // An unstarred row's star waits for the pointer or keyboard, so the list stays quiet.
        className={`absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded-md transition-[color,background-color,opacity] hover:bg-surface-active max-md:size-8 ${starred ? "text-attention-text" : "text-fg-disabled opacity-0 group-hover/row:opacity-100 group-has-data-highlighted/row:opacity-100 hover:text-fg-secondary max-md:opacity-100"}`}
      >
        <Star size={13} strokeWidth={1.75} className={starred ? "fill-current" : ""} />
      </button>
    </div>
  );
}
