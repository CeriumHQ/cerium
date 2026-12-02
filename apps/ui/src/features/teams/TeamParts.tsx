import { teamLead, teamRoleOf, type ModelInfo, type Team, type TeamRole } from "@cerium/protocol";
import { Button } from "@base-ui/react/button";
import { use, type ReactNode } from "react";

import { ProviderLogo } from "../../components/ProviderLogo.tsx";
import { Tooltip } from "../../components/ui/Tooltip.tsx";
import { chipClass } from "../composer/Pickers.tsx";
import { roleModelLabel, teamProviders, ThreadTeamContext } from "./teams.ts";

// How a team looks wherever it shows, in the window's own terms: a role is its name in the user's
// words beside the mark of the harness that runs it, and a team is its name beside its harnesses' marks.

/** The team's harnesses' marks side by side, lead's first; past `max`, a count of the rest. */
export function TeamLogos({
  team,
  size = 13,
  max = 4,
}: {
  readonly team: Team;
  readonly size?: number;
  readonly max?: number;
}) {
  const providers = teamProviders(team);
  const rest = providers.length - max;
  return (
    <span className="flex shrink-0 items-center gap-1" aria-hidden>
      {providers.slice(0, max).map((provider) => (
        <ProviderLogo key={provider} provider={provider} size={size} />
      ))}
      {rest > 0 ? <span className="text-caption text-fg-tertiary tabular-nums">+{rest}</span> : null}
    </span>
  );
}

/** What sets a role apart on its team, said beside its name: it leads, or it only reads. */
export const roleTag = (team: Team, role: TeamRole): string | undefined =>
  role.id === teamLead(team)?.id ? "Lead" : role.review === true ? "Read only" : undefined;

/** The team role by role: each name, what sets it apart, and the model that does it. */
export function TeamBreakdown({
  team,
  models,
}: {
  readonly team: Team;
  readonly models: ReadonlyArray<ModelInfo>;
}) {
  return (
    <div className="flex min-w-52 flex-col gap-1.5 py-0.5">
      <span className="font-medium text-fg-primary">{team.name}</span>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-1">
        {team.roles.map((role) => {
          const tag = roleTag(team, role);
          return (
            <div key={role.id} className="col-span-full grid grid-cols-subgrid items-baseline">
              <dt className="flex min-w-0 items-baseline gap-1.5 text-fg-secondary">
                <span className="max-w-36 truncate">{role.name}</span>
                {tag ? <span className="shrink-0 text-caption text-fg-tertiary">{tag}</span> : null}
              </dt>
              <dd className="flex min-w-0 items-center gap-1.5 self-center text-fg-primary">
                <ProviderLogo provider={role.provider} size={11} />
                <span className="truncate">{roleModelLabel(models, role)}</span>
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

/** An agent's name where a list shows it: its role on the thread's team, else `fallback`. */
export function AgentRoleLabel({
  agent,
  fallback,
}: {
  readonly agent: { readonly role: string; readonly parentId?: string | undefined };
  readonly fallback: ReactNode;
}) {
  const team = use(ThreadTeamContext);
  const role = team ? teamRoleOf(team, agent) : undefined;
  return role?.name ?? fallback;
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
        className={`${chipClass} cursor-default`}
      >
        <TeamLogos team={team} max={3} />
        <span className="max-w-32 truncate font-medium text-fg-primary max-md:hidden">{team.name}</span>
      </Button>
    </Tooltip>
  );
}
