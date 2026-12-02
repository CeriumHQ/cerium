import { Button } from "@base-ui/react/button";
import {
  defaultTeams,
  OFFERED_PROVIDERS,
  teamLead,
  teamProblem,
  type ModelInfo,
  type ProviderId,
  type Team,
  type TeamRole,
} from "@cerium/protocol";
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Crown,
  Eye,
  MoreHorizontal,
  Plus,
  Sparkles,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useState, type CSSProperties, type KeyboardEvent } from "react";

import { buttonClass } from "../../components/ui/Button.tsx";
import { MenuItem, MenuPopup, MenuRoot, MenuSeparator, MenuTrigger } from "../../components/ui/Menu.tsx";
import { Tooltip } from "../../components/ui/Tooltip.tsx";
import { ModelPicker } from "../composer/ModelPicker.tsx";
import { effortFor, modelKey, speedFor, useModels } from "../composer/models.ts";
import { TeamLogos } from "../teams/TeamParts.tsx";
import { newTeamId, roleHue, roleModel } from "../teams/teams.ts";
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
  const disabled = saved === undefined;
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
      description="Roles you name, each mapped to a model. Pick a team in the model menu and its lead hands each role's work to that model, all in one thread on the same checkout."
      action={
        teams.length > 0 ? (
          <Button
            disabled={disabled || offered.length === 0}
            onClick={() => add(blank())}
            className={buttonClass({ tone: "neutral", size: "sm" })}
          >
            <Plus size={13} strokeWidth={1.75} />
            New team
          </Button>
        ) : undefined
      }
    >
      {error ? <p className="-mt-4 text-meta text-error-text">{error}</p> : null}
      {offered.length === 0 ? (
        <SettingsNote>
          No harness can run yet.{" "}
          {onOpen ? (
            <button
              type="button"
              onClick={onOpen}
              className="text-fg-secondary underline-offset-2 hover:underline"
            >
              Set one up
            </button>
          ) : null}
        </SettingsNote>
      ) : teams.length === 0 ? (
        <EmptyTeams
          disabled={disabled}
          onExample={() => add(exampleTeam(offered))}
          onBlank={() => add(blank())}
        />
      ) : (
        <div className="flex flex-col gap-4">
          {teams.map((team, at) => (
            <TeamCard
              key={team.id}
              team={team}
              models={models}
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

function EmptyTeams({
  disabled,
  onExample,
  onBlank,
}: {
  disabled: boolean;
  onExample: () => void;
  onBlank: () => void;
}) {
  return (
    <SettingsCard className="flex flex-col items-center gap-3 px-6 py-9 text-center">
      <span className="grid size-10 place-items-center rounded-xl border border-line-subtle bg-surface-raised text-fg-secondary">
        <Users size={18} strokeWidth={1.75} />
      </span>
      <div className="flex max-w-sm flex-col gap-1">
        <p className="text-body font-medium text-fg-primary">No teams yet</p>
        <p className="text-meta leading-relaxed text-fg-tertiary">
          A team puts a model on each kind of work, such as Planning, Design, Copy and Review, and runs them
          together in one thread.
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-2 pt-1">
        <Button
          disabled={disabled}
          onClick={onExample}
          className={buttonClass({ tone: "primary", size: "sm" })}
        >
          <Sparkles size={13} strokeWidth={1.75} />
          Start from an example
        </Button>
        <Button
          disabled={disabled}
          onClick={onBlank}
          className={buttonClass({ tone: "neutral", size: "sm" })}
        >
          Blank team
        </Button>
      </div>
    </SettingsCard>
  );
}

/** One team: its name and harnesses over a row per role, and a way to add another role. */
function TeamCard({
  team,
  models,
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
  ready: ReadonlySet<ProviderId>;
  disabled: boolean;
  first: boolean;
  last: boolean;
  onChange: (team: Team) => void;
  onMove: (by: -1 | 1) => void;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const lead = teamLead(team);
  const problem = teamProblem(team);
  const offered = models.filter((model) => ready.has(model.provider));
  const setRoles = (roles: ReadonlyArray<TeamRole>) => {
    const kept = roles.some((role) => role.id === team.lead);
    const { lead: _, ...rest } = team;
    onChange({ ...rest, roles: [...roles], ...(kept ? { lead: team.lead! } : {}) });
  };
  const changeRole = (next: TeamRole) =>
    setRoles(team.roles.map((role) => (role.id === next.id ? next : role)));

  return (
    <SettingsCard className="flex flex-col divide-y divide-line-subtle overflow-hidden">
      <div className="flex h-12 items-center gap-2.5 pr-2.5 pl-3">
        <TeamLogos team={team} size="md" />
        <InlineText
          label="Team name"
          value={team.name}
          disabled={disabled}
          onCommit={(name) => onChange({ ...team, name })}
          className="max-w-56 min-w-16 text-body font-medium text-fg-primary field-sizing-content"
        />
        <span className="text-meta whitespace-nowrap text-fg-tertiary tabular-nums">
          {team.roles.length} {team.roles.length === 1 ? "role" : "roles"}
        </span>
        {problem ? (
          <span className="rounded-full bg-attention/15 px-2 py-0.5 text-caption whitespace-nowrap text-attention-text">
            {problem}
          </span>
        ) : null}
        <MenuRoot>
          <MenuTrigger>
            <Button
              aria-label={`More for ${team.name}`}
              disabled={disabled}
              className="ml-auto grid size-7 shrink-0 place-items-center rounded-md text-fg-tertiary transition-colors hover:bg-surface-hover hover:text-fg-primary data-disabled:opacity-40 data-popup-open:bg-surface-active"
            >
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
            <MenuItem icon={Trash2} onClick={onRemove}>
              Delete team
            </MenuItem>
          </MenuPopup>
        </MenuRoot>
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
          onChange={changeRole}
          onLead={() => onChange({ ...team, lead: role.id })}
          onMove={(by) => setRoles(moved(team.roles, at, by))}
          onRemove={
            team.roles.length > 1
              ? () => setRoles(team.roles.filter((each) => each.id !== role.id))
              : undefined
          }
        />
      ))}
      <div className="flex h-10 items-center px-1.5">
        <Button
          disabled={disabled || offered.length === 0}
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
          className="flex h-7 items-center gap-1.5 rounded-md px-2 text-meta text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg-primary data-disabled:opacity-40"
        >
          <Plus size={13} strokeWidth={1.75} />
          Add role
        </Button>
      </div>
    </SettingsCard>
  );
}

/**
 * A role: its category and what it covers, the model it runs with that model's effort and speed, and
 * whether it leads or reviews. Moves and leaves from the buttons its row shows on hover.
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
  const hue = roleHue(team, role);
  const toggle =
    "flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-caption transition-colors data-disabled:opacity-40";
  return (
    <div className="group/role flex flex-col gap-1 py-2 pr-2.5 pl-3">
      <div className="flex min-w-0 items-center gap-2 max-md:flex-wrap">
        <span
          style={{ "--role": hue } as CSSProperties}
          className="size-2.5 shrink-0 rounded-full bg-(--role) ring-3 ring-[color-mix(in_oklab,var(--role)_22%,transparent)]"
          aria-hidden
        />
        <InlineText
          label="Role name"
          value={role.name}
          disabled={disabled}
          onCommit={(name) => onChange({ ...role, name })}
          className="min-w-24 flex-1 text-body font-medium text-fg-primary"
        />
        <span className="ml-auto flex shrink-0 items-center gap-1 max-md:ml-6 max-md:basis-full">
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
          <span className="flex w-[6.5rem] shrink-0 items-center gap-1">
            <Tooltip label={lead ? "Leads the thread" : "Make this role the lead"}>
              <Button
                aria-label={`${role.name} leads`}
                aria-pressed={lead}
                disabled={disabled || role.review === true}
                onClick={() => {
                  if (!lead) onLead();
                }}
                className={`${toggle} ${
                  lead
                    ? "bg-attention/15 font-medium text-attention-text"
                    : "text-fg-tertiary hover:bg-surface-hover hover:text-fg-primary"
                }`}
              >
                <Crown size={12} strokeWidth={2} />
                {lead ? "Lead" : null}
              </Button>
            </Tooltip>
            <Tooltip
              label={role.review ? "Reviews the checkout, read only" : "Make this a read-only review step"}
            >
              <Button
                aria-label={`${role.name} reviews`}
                aria-pressed={role.review === true}
                disabled={disabled || lead}
                onClick={() => {
                  const { review: _, ...rest } = role;
                  onChange(role.review ? rest : { ...rest, review: true });
                }}
                className={`${toggle} ${
                  role.review
                    ? "bg-surface-selected font-medium text-fg-primary"
                    : "text-fg-tertiary hover:bg-surface-hover hover:text-fg-primary"
                }`}
              >
                <Eye size={12} strokeWidth={2} />
                {role.review ? "Review" : null}
              </Button>
            </Tooltip>
          </span>
          <span className="flex items-center opacity-0 transition-opacity group-focus-within/role:opacity-100 group-hover/role:opacity-100 max-md:opacity-100 pointer-coarse:opacity-100">
            {(
              [
                { by: -1, label: "up", icon: ArrowUp, end: first },
                { by: 1, label: "down", icon: ArrowDown, end: last },
              ] as const
            ).map(({ by, label, icon: Icon, end }) => (
              <Button
                key={label}
                aria-label={`Move ${role.name} ${label}`}
                disabled={disabled || end}
                onClick={() => onMove(by)}
                className="grid size-7 place-items-center rounded-md text-fg-tertiary transition-colors hover:bg-surface-hover hover:text-fg-primary data-disabled:opacity-30"
              >
                <Icon size={13} strokeWidth={1.75} />
              </Button>
            ))}
            <Button
              aria-label={`Remove ${role.name}`}
              disabled={disabled || onRemove === undefined}
              onClick={onRemove}
              className="grid size-7 place-items-center rounded-md text-fg-tertiary transition-colors hover:bg-surface-hover hover:text-fg-primary data-disabled:opacity-30"
            >
              <X size={14} strokeWidth={1.75} />
            </Button>
          </span>
        </span>
      </div>
      <div className="pl-4.5">
        <InlineText
          label={`What ${role.name} covers`}
          value={role.guidance ?? ""}
          placeholder="What this role covers (optional)"
          disabled={disabled}
          allowEmpty
          onCommit={(guidance) => {
            const { guidance: _, ...rest } = role;
            onChange(guidance.trim() === "" ? rest : { ...rest, guidance });
          }}
          className="w-full text-meta text-fg-secondary"
        />
      </div>
    </div>
  );
}

/**
 * Text edited in place: it looks like text until hovered or focused, and saves when it loses focus or
 * on Enter; Escape puts it back. An empty name is put back too, unless `allowEmpty`.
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
  const shown = draft ?? value;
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
      requestAnimationFrame(() => (event.target as HTMLInputElement).blur());
    }
  };
  return (
    <input
      aria-label={label}
      value={shown}
      placeholder={placeholder}
      disabled={disabled}
      spellCheck={false}
      autoComplete="off"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={onKeyDown}
      className={`h-7 min-w-0 rounded-md border border-transparent bg-transparent px-1.5 transition-colors outline-none placeholder:text-fg-disabled hover:bg-surface-hover focus:border-line-strong focus:bg-surface-sunken disabled:opacity-60 ${className ?? ""}`}
    />
  );
}
