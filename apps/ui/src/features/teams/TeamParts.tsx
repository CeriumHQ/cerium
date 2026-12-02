import {
  teamLead,
  teamRoleOf,
  type ModelInfo,
  type ProviderId,
  type Team,
  type TeamRole,
} from "@cerium/protocol";
import { Button } from "@base-ui/react/button";
import { Crown, Eye, Users } from "lucide-react";
import { use, type CSSProperties, type ReactNode } from "react";

import { ProviderLogo } from "../../components/ProviderLogo.tsx";
import { Tooltip } from "../../components/ui/Tooltip.tsx";
import { roleHue, roleModelLabel, teamProviders, ThreadTeamContext } from "./teams.ts";

// How a team looks wherever it shows: a cluster of its harnesses' logos, a badge per role in that
// role's hue, and a card that breaks the team down into category and model.

const tile = {
  sm: { box: "size-[18px]", logo: 10 },
  md: { box: "size-[22px]", logo: 13 },
} as const;

/** The team's harnesses as overlapping round tiles, lead first; past `max`, a count of the rest. */
export function TeamLogos({
  team,
  size = "sm",
  max = 4,
}: {
  readonly team: Team;
  readonly size?: keyof typeof tile;
  readonly max?: number;
}) {
  const providers = teamProviders(team);
  const shown = providers.slice(0, max);
  const rest = providers.length - shown.length;
  const { box, logo } = tile[size];
  return (
    <span className="flex shrink-0 items-center" aria-hidden>
      {shown.map((provider, at) => (
        <span
          key={provider}
          style={{ zIndex: shown.length - at }}
          className={`grid ${box} place-items-center rounded-full border border-line-strong text-fg-primary [background:linear-gradient(var(--color-surface-raised),var(--color-surface-raised)),var(--color-surface-window)] ${at === 0 ? "" : "-ml-1"}`}
        >
          <ProviderLogo provider={provider} size={logo} />
        </span>
      ))}
      {rest > 0 ? (
        <span
          className={`-ml-1 grid ${box} place-items-center rounded-full border border-line-subtle bg-surface-sunken text-[9px] font-medium text-fg-secondary tabular-nums`}
        >
          +{rest}
        </span>
      ) : null}
    </span>
  );
}

/** A role's category, in its hue; with its harness's logo where the model isn't said beside it. */
export function RoleBadge({
  team,
  role,
  provider,
  className,
}: {
  readonly team: Team;
  readonly role: TeamRole;
  readonly provider?: ProviderId | undefined;
  readonly className?: string | undefined;
}) {
  const hue = roleHue(team, role);
  return (
    <span
      style={{ "--role": hue } as CSSProperties}
      className={`inline-flex h-5 max-w-full min-w-0 shrink-0 items-center gap-1.5 rounded-full border border-[color-mix(in_oklab,var(--role)_45%,transparent)] bg-[color-mix(in_oklab,var(--role)_14%,transparent)] px-2 text-caption font-medium text-fg-primary ${className ?? ""}`}
    >
      {provider ? (
        <ProviderLogo provider={provider} size={10} />
      ) : (
        <span className="size-1.5 shrink-0 rounded-full bg-(--role)" />
      )}
      <span className="truncate">{role.name}</span>
    </span>
  );
}

/** The team, category by category: what each covers and the model that does it. */
export function TeamBreakdown({
  team,
  models,
  header = true,
}: {
  readonly team: Team;
  readonly models: ReadonlyArray<ModelInfo>;
  readonly header?: boolean;
}) {
  const lead = teamLead(team);
  return (
    <div className="flex w-max max-w-full min-w-60 flex-col gap-2 py-0.5">
      {header ? (
        <div className="flex items-center gap-2">
          <Users size={13} strokeWidth={1.75} className="shrink-0 text-fg-tertiary" />
          <span className="min-w-0 flex-1 truncate text-body font-medium text-fg-primary">{team.name}</span>
          <span className="shrink-0 text-caption text-fg-tertiary">One thread, one checkout</span>
        </div>
      ) : null}
      <ul className="grid grid-cols-[auto_auto_auto_auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1">
        {team.roles.map((role) => (
          <li key={role.id} className="col-span-full grid grid-cols-subgrid items-center text-meta">
            <span
              style={{ background: roleHue(team, role) }}
              className="size-1.5 shrink-0 rounded-full"
              aria-hidden
            />
            <span className="max-w-36 truncate font-medium text-fg-primary">{role.name}</span>
            <span className="shrink-0 text-fg-disabled" aria-hidden>
              →
            </span>
            <ProviderLogo provider={role.provider} size={11} />
            <span className="min-w-0 flex-1 truncate text-fg-secondary">{roleModelLabel(models, role)}</span>
            {role.id === lead?.id ? (
              <Crown size={11} strokeWidth={2} className="shrink-0 text-attention-text" aria-label="Lead" />
            ) : role.review ? (
              <Eye size={11} strokeWidth={2} className="shrink-0 text-fg-tertiary" aria-label="Reviews" />
            ) : (
              <span />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * An agent's name where a list shows it: its team role's badge in a thread a team works in (the lead's
 * with a crown), else `fallback`.
 */
export function AgentRoleLabel({
  agent,
  fallback,
}: {
  readonly agent: { readonly role: string; readonly parentId?: string | undefined };
  readonly fallback: ReactNode;
}) {
  const team = use(ThreadTeamContext);
  const role = team ? teamRoleOf(team, agent) : undefined;
  if (team === undefined || role === undefined) return fallback;
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <RoleBadge team={team} role={role} />
      {agent.parentId === undefined ? (
        <Crown size={11} strokeWidth={2} className="shrink-0 text-attention-text" aria-label="Lead" />
      ) : null}
    </span>
  );
}

/**
 * The thread's team at a glance: its name and a badge per role, lit once that role has an agent and
 * pulsing while it works.
 */
export function TeamStrip({
  agents,
}: {
  readonly agents: ReadonlyArray<{
    readonly role: string;
    readonly parentId?: string | undefined;
    readonly working: boolean;
  }>;
}) {
  const team = use(ThreadTeamContext);
  if (team === undefined) return null;
  const lead = teamLead(team);
  const stateOf = (role: TeamRole) => {
    const playing = agents.filter((agent) => teamRoleOf(team, agent)?.id === role.id);
    return playing.length === 0 ? "waiting" : playing.some((agent) => agent.working) ? "working" : "joined";
  };
  return (
    <div className="flex flex-col gap-2 border-b border-line-subtle px-3 py-2.5">
      <div className="flex items-center gap-2">
        <TeamLogos team={team} />
        <span className="min-w-0 flex-1 truncate text-meta font-medium text-fg-primary">{team.name}</span>
        <span className="shrink-0 text-caption text-fg-tertiary">Shared checkout</span>
      </div>
      <ul className="flex flex-wrap gap-1.5" aria-label="Team roles">
        {team.roles.map((role) => {
          const state = stateOf(role);
          return (
            <li
              key={role.id}
              className={`relative transition-opacity ${state === "waiting" ? "opacity-45" : ""}`}
              title={`${role.name}: ${state === "waiting" ? "not started yet" : state}`}
            >
              <RoleBadge team={team} role={role} provider={role.provider} />
              {state === "working" ? (
                <span
                  style={{ background: roleHue(team, role) }}
                  className="absolute -top-0.5 -right-0.5 size-2 animate-pulse rounded-full ring-2 ring-surface-panel"
                />
              ) : null}
              {role.id === lead?.id ? <span className="sr-only">(lead)</span> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The open thread's team, beside its lead's model in the message box; hovering breaks it down. */
export function ThreadTeamChip({ models }: { readonly models: ReadonlyArray<ModelInfo> }) {
  const team = use(ThreadTeamContext);
  if (team === undefined) return null;
  return (
    <Tooltip label={<TeamBreakdown team={team} models={models} />} side="top" wide>
      <Button
        focusableWhenDisabled
        aria-label={`Team: ${team.name}`}
        className="flex h-8 shrink-0 cursor-default items-center gap-1.5 rounded-full px-2 text-meta whitespace-nowrap text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg-primary"
      >
        <TeamLogos team={team} size="md" max={3} />
        <span className="max-w-32 truncate font-medium text-fg-primary max-md:hidden">{team.name}</span>
      </Button>
    </Tooltip>
  );
}
