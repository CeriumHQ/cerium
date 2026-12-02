import {
  teamLead,
  teamProblem,
  teamRoleOf,
  teamSpecialists,
  type ModelInfo,
  type ProviderId,
  type Team,
  type TeamRole,
} from "@cerium/protocol";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { createContext } from "react";

import { settingsAtom } from "../../backend/atoms.ts";
import { providerName } from "../threads/model.ts";

// Teams as the window reads them: the user's teams from the driven machine's settings, what each role
// runs, and the team of the thread on screen.

const noTeams: ReadonlyArray<Team> = [];

/** The user's teams, in their order; none while the settings load or on a backend without teams. */
export const useTeams = (): ReadonlyArray<Team> =>
  AsyncResult.getOrElse(useAtomValue(settingsAtom), () => undefined)?.teams.teams ?? noTeams;

/** The team a thread started with, for what draws its agents (transcript, inspector, composer). */
export const ThreadTeamContext = createContext<Team | undefined>(undefined);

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

/**
 * What keeps a team from starting here, said in the model menu; absent when it can. A role whose
 * harness has listed its models but not the role's waits for the user to pick another in Settings.
 */
export const teamUnready = (
  team: Team,
  available: ReadonlySet<ProviderId>,
  models: ReadonlyArray<ModelInfo>,
): string | undefined => {
  const problem = teamProblem(team);
  if (problem !== undefined) return problem;
  const off = team.roles.find((role) => !available.has(role.provider));
  if (off !== undefined) return `Needs ${providerName[off.provider]}`;
  const gone = team.roles.find(
    (role) =>
      models.some((model) => model.provider === role.provider) && roleModel(models, role) === undefined,
  );
  return gone === undefined ? undefined : `${gone.name}'s model is gone`;
};

/** The roles the lead hasn't handed work to yet, in the team's order. */
export const rolesWaiting = (
  team: Team,
  agents: ReadonlyArray<{ readonly role: string; readonly parentId?: string | undefined }>,
): ReadonlyArray<TeamRole> =>
  teamSpecialists(team).filter((role) => !agents.some((agent) => teamRoleOf(team, agent)?.id === role.id));

/** A new id for a team or role. */
export const newTeamId = (): string => crypto.randomUUID();
