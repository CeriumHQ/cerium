import { Button } from "@base-ui/react/button";
import {
  defaultTeams,
  OFFERED_PROVIDERS,
  teamLead,
  type ModelInfo,
  type ProviderId,
  type Team,
  type TeamRole,
} from "@cerium/protocol";
import { ArrowDown, ArrowUp, Copy, Eye, Flag, MoreHorizontal, Plus, Trash2, X } from "lucide-react";
import { useState, type KeyboardEvent } from "react";

import { buttonClass } from "../../components/ui/Button.tsx";
import {
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
} from "../../components/ui/Menu.tsx";
import { ModelPicker } from "../composer/ModelPicker.tsx";
import { effortFor, modelKey, speedFor, useModels } from "../composer/models.ts";
import { roleTag } from "../teams/TeamParts.tsx";
import { newTeamId, roleModel, teamUnready } from "../teams/teams.ts";
import type { HarnessIndicator } from "../threads/Sidebar.tsx";
import { readyProviders } from "./ModelGroups.tsx";
import { SettingsCard, SettingsNote, SettingsPage } from "./parts.tsx";
import { useSetting } from "./useSetting.ts";

// Teams: named rosters of roles, each a category of work in the user's words mapped to a model. The
// model menu offers each team in place of a single model; the thread it starts is led by the team's
// lead role, which hands each other category to its model on the same checkout.

/** The models an example team's roles prefer, best first; the first one offered here is used. */
const EXAMPLE: ReadonlyArray<{
  readonly name: string;
  readonly guidance: string;
  readonly prefer: ReadonlyArray<string>;
  readonly review?: boolean;
}> = [
  {
    name: "Planning",
    guidance: "Breaks the task into steps and settles interfaces first",
    prefer: ["claude/fable", "claude/opus"],
  },
  {
    name: "Design",
    guidance: "Layout, components and visual polish",
    prefer: ["claude/opus", "claude/sonnet"],
  },
  {
    name: "Prose/Copywriting",
    guidance: "Product copy, empty states and docs",
    prefer: ["antigravity/", "grok/", "claude/sonnet"],
  },
  {
    name: "Final Review",
    guidance: "Reviews the shared checkout before the lead reports back",
    prefer: ["codex/", "claude/opus"],
    review: true,
  },
];

/** The example team, on the models the ready harnesses offer; a `provider/` prefix takes its default. */
const exampleTeam = (models: ReadonlyArray<ModelInfo>): Team => {
  const pickFor = (prefer: ReadonlyArray<string>) => {
    for (const each of prefer) {
      const found = each.endsWith("/")
        ? (models.find((model) => `${model.provider}/` === each && model.isDefault === true) ??
          models.find((model) => `${model.provider}/` === each))
        : models.find((model) => modelKey(model) === each);
      if (found) return found;
    }
    return models[0];
  };
  const roles = EXAMPLE.flatMap((example): ReadonlyArray<TeamRole> => {
    const model = pickFor(example.prefer);
    return model === undefined
      ? []
      : [
          {
            id: newTeamId(),
            name: example.name,
            guidance: example.guidance,
            provider: model.provider,
            model: model.id,
            ...(example.review ? { review: true } : {}),
          },
        ];
  });
  return { id: newTeamId(), name: "Ship it", roles, ...(roles[0] ? { lead: roles[0].id } : {}) };
};

const blankRole = (models: ReadonlyArray<ModelInfo>, name: string): TeamRole | undefined => {
  const model = models.find((each) => each.isDefault === true) ?? models[0];
  return model === undefined
    ? undefined
    : { id: newTeamId(), name, provider: model.provider, model: model.id };
};

/** A name not yet on the list, from `base`: "Role", then "Role 2" and on. */
const freshName = (base: string, taken: ReadonlyArray<string>) => {
  const lower = new Set(taken.map((each) => each.trim().toLowerCase()));
  if (!lower.has(base.toLowerCase())) return base;
  let at = 2;
  while (lower.has(`${base} ${at}`.toLowerCase())) at++;
  return `${base} ${at}`;
};

const moved = <T,>(list: ReadonlyArray<T>, from: number, by: -1 | 1): ReadonlyArray<T> => {
  const to = from + by;
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
};

/** The teams page: the user's teams, each a card of its roles, and a way to make another. */
export function TeamsSettings({
  harnesses,
  onOpen,
}: {
  harnesses: ReadonlyArray<HarnessIndicator>;
  /** Opens the harnesses page, while none can run. */
  onOpen?: () => void;
}) {
  const { value, saved, save, error } = useSetting("teams", defaultTeams);
  const models = useModels();
  const ready = readyProviders(harnesses);
  const offered = models.filter((model) => ready.has(model.provider));
  const teams = value.teams;
  const disabled = saved === undefined || offered.length === 0;
  const setTeams = (next: ReadonlyArray<Team>) => save({ teams: [...next] });
  const add = (team: Team) => setTeams([...teams, team]);
  const blank = (): Team => {
    const role = blankRole(offered, "Lead");
    return {
      id: newTeamId(),
      name: freshName(
        "New team",
        teams.map((team) => team.name),
      ),
      roles: role ? [role] : [],
      ...(role ? { lead: role.id } : {}),
    };
  };

  return (
    <SettingsPage
      perMachine
      title="Teams"
      description="Give each kind of work its own model. Pick a team in the model menu and its lead hands each role its part, all in one thread on one checkout."
      action={
        teams.length > 0 ? (
          <Button disabled={disabled} onClick={() => add(blank())} className={buttonClass({ size: "sm" })}>
            <Plus size={13} strokeWidth={1.75} />
            New team
          </Button>
        ) : undefined
      }
    >
      {error ? <p className="-mt-4 text-meta text-error-text">{error}</p> : null}
      {offered.length === 0 ? (
        <SettingsNote>
          A team needs a harness that can run.{" "}
          {onOpen ? (
            <button
              type="button"
              onClick={onOpen}
              className="text-fg-secondary underline-offset-2 hover:text-fg-primary hover:underline"
            >
              Set one up
            </button>
          ) : null}
        </SettingsNote>
      ) : teams.length === 0 ? (
        <SettingsCard className="flex items-center gap-4 py-3 pr-3 pl-4 max-md:flex-col max-md:items-start">
          <p className="min-w-0 flex-1 text-body leading-relaxed text-fg-tertiary">
            No teams yet. The example gives Planning, Design, Copy and Final Review each a model you can run;
            change any of it after.
          </p>
          <span className="flex shrink-0 items-center gap-1.5">
            <Button
              disabled={disabled}
              onClick={() => add(blank())}
              className={buttonClass({ tone: "quiet", size: "sm" })}
            >
              Blank team
            </Button>
            <Button
              disabled={disabled}
              onClick={() => add(exampleTeam(offered))}
              className={buttonClass({ size: "sm" })}
            >
              Use the example
            </Button>
          </span>
        </SettingsCard>
      ) : (
        <div className="flex flex-col gap-3">
          {teams.map((team, at) => (
            <TeamCard
              key={team.id}
              team={team}
              models={models}
              offered={offered}
              ready={ready}
              disabled={disabled}
              first={at === 0}
              last={at === teams.length - 1}
              onChange={(next) => setTeams(teams.map((each) => (each.id === team.id ? next : each)))}
              onMove={(by) => setTeams(moved(teams, at, by))}
              onDuplicate={() =>
                setTeams([
                  ...teams.slice(0, at + 1),
                  duplicate(
                    team,
                    freshName(
                      `${team.name} copy`,
                      teams.map((each) => each.name),
                    ),
                  ),
                  ...teams.slice(at + 1),
                ])
              }
              onRemove={() => setTeams(teams.filter((each) => each.id !== team.id))}
            />
          ))}
        </div>
      )}
    </SettingsPage>
  );
}

/** The team again with new ids, the lead kept on the same role. */
const duplicate = (team: Team, name: string): Team => {
  const ids = new Map(team.roles.map((role) => [role.id, newTeamId()]));
  const lead = teamLead(team);
  return {
    id: newTeamId(),
    name,
    roles: team.roles.map((role) => ({ ...role, id: ids.get(role.id)! })),
    ...(lead ? { lead: ids.get(lead.id)! } : {}),
  };
};

// A row's quiet buttons: they show while it's hovered or holds focus, and always on a touch screen.
const quietButton =
  "grid size-7 shrink-0 place-items-center rounded-md text-fg-tertiary transition-[opacity,color,background-color] hover:bg-surface-hover hover:text-fg-primary data-disabled:opacity-40 data-popup-open:bg-surface-active data-popup-open:text-fg-primary data-popup-open:opacity-100 max-md:size-9";
const revealed =
  "opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 focus-visible:opacity-100 max-md:opacity-100 pointer-coarse:opacity-100";

/** One team: its name and Add over a row per role, as Roster draws a harness. */
function TeamCard({
  team,
  models,
  offered,
  ready,
  disabled,
  first,
  last,
  onChange,
  onMove,
  onDuplicate,
  onRemove,
}: {
  team: Team;
  models: ReadonlyArray<ModelInfo>;
  offered: ReadonlyArray<ModelInfo>;
  ready: ReadonlySet<ProviderId>;
  disabled: boolean;
  first: boolean;
  last: boolean;
  onChange: (team: Team) => void;
  onMove: (by: -1 | 1) => void;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const problem = teamUnready(team, ready, models);
  const lead = teamLead(team);
  const setRoles = (roles: ReadonlyArray<TeamRole>) => {
    const kept = roles.some((role) => role.id === team.lead);
    const { lead: _, ...rest } = team;
    onChange({ ...rest, roles: [...roles], ...(kept ? { lead: team.lead! } : {}) });
  };

  return (
    <SettingsCard className="flex flex-col divide-y divide-line-subtle">
      <div className="flex h-11 items-center gap-2 pr-2.5 pl-4">
        <InlineText
          label="Team name"
          value={team.name}
          disabled={disabled}
          onCommit={(name) => onChange({ ...team, name })}
          className="h-7 max-w-64 text-body font-medium text-fg-primary field-sizing-content"
        />
        <span className="shrink-0 text-meta text-fg-tertiary tabular-nums">
          {team.roles.length} {team.roles.length === 1 ? "role" : "roles"}
        </span>
        {problem ? <span className="truncate text-meta text-attention-text">{problem}</span> : null}
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          <Button
            disabled={disabled}
            onClick={() => {
              const role = blankRole(
                offered,
                freshName(
                  "Role",
                  team.roles.map((each) => each.name),
                ),
              );
              if (role) setRoles([...team.roles, role]);
            }}
            className="flex h-7 items-center gap-1 rounded-md px-2 text-meta text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg-primary data-disabled:opacity-40"
          >
            <Plus size={13} strokeWidth={1.75} />
            Add role
          </Button>
          <MenuRoot>
            <MenuTrigger>
              <Button aria-label={`More for ${team.name}`} disabled={disabled} className={quietButton}>
                <MoreHorizontal size={15} strokeWidth={1.75} />
              </Button>
            </MenuTrigger>
            <MenuPopup>
              <MenuItem icon={ArrowUp} disabled={first} onClick={() => onMove(-1)}>
                Move up
              </MenuItem>
              <MenuItem icon={ArrowDown} disabled={last} onClick={() => onMove(1)}>
                Move down
              </MenuItem>
              <MenuItem icon={Copy} onClick={onDuplicate}>
                Duplicate
              </MenuItem>
              <MenuSeparator />
              <MenuItem icon={Trash2} tone="danger" onClick={onRemove}>
                Delete team
              </MenuItem>
            </MenuPopup>
          </MenuRoot>
        </span>
      </div>
      {team.roles.map((role, at) => (
        <RoleRow
          key={role.id}
          team={team}
          role={role}
          lead={role.id === lead?.id}
          models={models}
          ready={ready}
          disabled={disabled}
          first={at === 0}
          last={at === team.roles.length - 1}
          onChange={(next) => setRoles(team.roles.map((each) => (each.id === next.id ? next : each)))}
          onLead={() => onChange({ ...team, lead: role.id })}
          onMove={(by) => setRoles(moved(team.roles, at, by))}
          onRemove={
            team.roles.length > 1
              ? () => setRoles(team.roles.filter((each) => each.id !== role.id))
              : undefined
          }
        />
      ))}
    </SettingsCard>
  );
}

/**
 * A role: its name and what it covers, edited where they show, beside the model it runs with that
 * model's effort and speed. Leading, reading only, its place and leaving are in its menu.
 */
function RoleRow({
  team,
  role,
  lead,
  models,
  ready,
  disabled,
  first,
  last,
  onChange,
  onLead,
  onMove,
  onRemove,
}: {
  team: Team;
  role: TeamRole;
  lead: boolean;
  models: ReadonlyArray<ModelInfo>;
  ready: ReadonlySet<ProviderId>;
  disabled: boolean;
  first: boolean;
  last: boolean;
  onChange: (role: TeamRole) => void;
  onLead: () => void;
  onMove: (by: -1 | 1) => void;
  /** Absent for a team's only role. */
  onRemove: (() => void) | undefined;
}) {
  const model = roleModel(models, role);
  const effort = model ? effortFor(model, role.effort) : undefined;
  const speed = model ? speedFor(model, role.speed) : undefined;
  const tag = roleTag(team, role);
  return (
    <div className="group/row flex min-h-14 items-center gap-3 py-2 pr-2.5 pl-4 max-md:flex-wrap max-md:gap-y-1.5">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-2">
          <InlineText
            label="Role name"
            value={role.name}
            disabled={disabled}
            onCommit={(name) => onChange({ ...role, name })}
            className="h-7 max-w-full text-body text-fg-primary field-sizing-content"
          />
          {tag ? <span className="shrink-0 text-caption text-fg-tertiary">{tag}</span> : null}
        </span>
        <InlineText
          label={`What ${role.name} covers`}
          value={role.guidance ?? ""}
          placeholder="What this role covers"
          disabled={disabled}
          allowEmpty
          onCommit={(guidance) => {
            const { guidance: _, ...rest } = role;
            onChange(guidance === "" ? rest : { ...rest, guidance });
          }}
          className="h-6 w-full text-meta text-fg-tertiary focus:text-fg-secondary"
        />
      </div>
      <span className="flex shrink-0 items-center gap-1 max-md:order-last max-md:-ml-2 max-md:basis-full">
        <ModelPicker
          variant="select"
          side="bottom"
          align="end"
          ariaLabel={`Model for ${role.name}`}
          models={models}
          providers={OFFERED_PROVIDERS}
          available={ready}
          shown={
            model
              ? { provider: model.provider, label: model.label, key: modelKey(model) }
              : { provider: role.provider, label: role.model }
          }
          effort={
            model && effort
              ? {
                  levels: model.efforts,
                  value: effort,
                  onPick: (next) => onChange({ ...role, effort: next }),
                }
              : undefined
          }
          effortShown={effort}
          speed={
            model
              ? {
                  speeds: model.speeds ?? [],
                  value: speed ?? "standard",
                  onPick: (next) => onChange({ ...role, speed: next }),
                }
              : undefined
          }
          speedShown={speed}
          onPick={(picked) => {
            const { effort: _effort, speed: _speed, ...rest } = role;
            onChange({ ...rest, provider: picked.provider, model: picked.id });
          }}
        />
      </span>
      <MenuRoot>
        <MenuTrigger>
          <Button
            aria-label={`More for ${role.name}`}
            disabled={disabled}
            className={`${quietButton} ${revealed}`}
          >
            <MoreHorizontal size={15} strokeWidth={1.75} />
          </Button>
        </MenuTrigger>
        <MenuPopup>
          {lead ? null : (
            <>
              <MenuItem icon={Flag} disabled={role.review === true} onClick={onLead}>
                Lead the thread
              </MenuItem>
              <MenuCheckboxItem
                checked={role.review === true}
                onCheckedChange={(review) => {
                  const { review: _, ...rest } = role;
                  onChange(review ? { ...rest, review: true } : rest);
                }}
                icon={Eye}
                closeOnClick
              >
                Read only
              </MenuCheckboxItem>
              <MenuSeparator />
            </>
          )}
          <MenuItem icon={ArrowUp} disabled={first} onClick={() => onMove(-1)}>
            Move up
          </MenuItem>
          <MenuItem icon={ArrowDown} disabled={last} onClick={() => onMove(1)}>
            Move down
          </MenuItem>
          {onRemove ? (
            <>
              <MenuSeparator />
              <MenuItem icon={X} tone="danger" onClick={onRemove}>
                Remove role
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </MenuRoot>
    </div>
  );
}

/**
 * Text edited where it shows: plain text until hovered or focused, saved when it loses focus or on
 * Enter; Escape puts it back. An empty name is put back too, unless `allowEmpty`.
 */
function InlineText({
  label,
  value,
  placeholder,
  disabled,
  allowEmpty = false,
  onCommit,
  className,
}: {
  label: string;
  value: string;
  placeholder?: string;
  disabled: boolean;
  allowEmpty?: boolean;
  onCommit: (value: string) => void;
  className?: string;
}) {
  const [draft, setDraft] = useState<string>();
  const commit = () => {
    if (draft === undefined) return;
    const next = draft.trim();
    setDraft(undefined);
    if (next === value.trim() || (next === "" && !allowEmpty)) return;
    onCommit(next);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") event.currentTarget.blur();
    if (event.key === "Escape") {
      setDraft(undefined);
      const input = event.currentTarget;
      requestAnimationFrame(() => input.blur());
    }
  };
  // The text lines up with the card's other text; the field's padding reaches past it.
  return (
    <input
      aria-label={label}
      value={draft ?? value}
      placeholder={placeholder}
      disabled={disabled}
      spellCheck={false}
      autoComplete="off"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={onKeyDown}
      className={`-mx-1.5 min-w-12 rounded-md bg-transparent px-1.5 text-ellipsis transition-colors outline-none placeholder:text-fg-disabled hover:bg-surface-hover focus:bg-surface-sunken focus:ring-1 focus:ring-line-strong disabled:opacity-60 ${className ?? ""}`}
    />
  );
}
