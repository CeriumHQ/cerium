import {
  teamLead,
  teamProblem,
  type ModelInfo,
  type ProviderId,
  type Team,
  type TeamRole,
} from "@cerium/protocol";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { createContext } from "react";

import { settingsAtom } from "../../backend/atoms.ts";

// Teams as the window reads them: the user's teams from the driven machine's settings, what each role
// runs, and the team of the thread on screen.

const noTeams: ReadonlyArray<Team> = [];

/** The user's teams, in their order; none while the settings load or on a backend without teams. */
export const useTeams = (): ReadonlyArray<Team> =>
  AsyncResult.getOrElse(useAtomValue(settingsAtom), () => undefined)?.teams.teams ?? noTeams;

/** The team a thread started with, for what draws its agents (transcript, inspector, composer). */
export const ThreadTeamContext = createContext<Team | undefined>(undefined);

/**
 * A role's own hue, from its place on the team, so each category keeps one colour wherever it shows.
 * Spread round the wheel from a warm start; lightness and chroma read on both light and dark.
 */
export const roleHue = (team: Team, role: Pick<TeamRole, "id">): string => {
  const at = Math.max(
    0,
    team.roles.findIndex((each) => each.id === role.id),
  );
  const hue = (28 + at * 67) % 360;
  return `oklch(0.72 0.14 ${hue})`;
};

/** The model a role runs, as its harness lists it; absent while the harness hasn't listed it. */
export const roleModel = (models: ReadonlyArray<ModelInfo>, role: TeamRole): ModelInfo | undefined =>
  models.find((model) => model.provider === role.provider && model.id === role.model);

/** A role's model as the window names it: the harness's label, or its id until listed. */
export const roleModelLabel = (models: ReadonlyArray<ModelInfo>, role: TeamRole): string =>
  roleModel(models, role)?.label ?? role.model;

/** Each harness on the team once, lead first, for its cluster of logos. */
export const teamProviders = (team: Team): ReadonlyArray<ProviderId> => {
  const lead = teamLead(team);
  const ordered = lead ? [lead, ...team.roles.filter((role) => role.id !== lead.id)] : team.roles;
  return [...new Set(ordered.map((role) => role.provider))];
};

/** A team the model menu can start: it has a lead, its names are distinct and every harness can run. */
export const teamReady = (team: Team, available: ReadonlySet<ProviderId>): boolean =>
  teamProblem(team) === undefined && team.roles.every((role) => available.has(role.provider));

/** What keeps a team from starting here, said in the model menu; absent when it can start. */
export const teamUnready = (team: Team, available: ReadonlySet<ProviderId>): string | undefined => {
  const problem = teamProblem(team);
  if (problem !== undefined) return problem;
  const off = team.roles.find((role) => !available.has(role.provider));
  return off === undefined ? undefined : `${off.name} needs a harness that isn't ready`;
};

/** A new id for a team or role. */
export const newTeamId = (): string => crypto.randomUUID();
