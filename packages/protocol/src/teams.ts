import { Schema } from "effect";

import { ReasoningEffort, StoredSpeed } from "./capabilities.ts";
import { LenientArray } from "./compat.ts";
import { ProviderId } from "./ids.ts";

// Teams: the user's named rosters of roles, each a category of work in their own words (Design,
// Planning, Final review…) mapped to one model. Picked in the model menu in place of a single model,
// a team starts one thread on one checkout, led by its lead role, which hands each category's work to
// its model on the same checkout.

/** One role on a team: a category of work and the model that does it. */
export const TeamRole = Schema.Struct({
  /** Stable while the role is renamed or moved. */
  id: Schema.NonEmptyString,
  /** The category, in the user's words, such as "Design" or "Prose/Copywriting". */
  name: Schema.NonEmptyString,
  /** What the role covers and how, in the user's words; handed to the lead with the team. */
  guidance: Schema.optionalKey(Schema.String),
  provider: ProviderId,
  model: Schema.NonEmptyString,
  effort: Schema.optionalKey(ReasoningEffort),
  /** The speed it runs at, where the model offers a choice; absent, the harness's own default. */
  speed: Schema.optionalKey(StoredSpeed),
  /**
   * A review step: it reads the shared checkout and reports, changing nothing, and the lead runs it
   * before finishing.
   */
  review: Schema.optionalKey(Schema.Boolean),
});
export type TeamRole = typeof TeamRole.Type;

/** A named team of roles. */
export const Team = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  roles: LenientArray(TeamRole),
  /** The id of the role that leads the thread; absent or gone, the first role that isn't a review. */
  lead: Schema.optionalKey(Schema.String),
});
export type Team = typeof Team.Type;

/** The user's teams, in the order the model menu lists them. */
export const TeamsSettings = Schema.Struct({ teams: LenientArray(Team) });
export type TeamsSettings = typeof TeamsSettings.Type;

export const defaultTeams: TeamsSettings = { teams: [] };

/** The role that leads a thread the team starts: the one marked, else the first that isn't a review. */
export const teamLead = (team: Team): TeamRole | undefined =>
  team.roles.find((role) => role.id === team.lead) ??
  team.roles.find((role) => role.review !== true) ??
  team.roles[0];

/** The roles the lead hands work to: every role but its own. */
export const teamSpecialists = (team: Team): ReadonlyArray<TeamRole> => {
  const lead = teamLead(team);
  return team.roles.filter((role) => role.id !== lead?.id);
};

const normal = (text: string) => text.trim().toLowerCase();

/**
 * The specialist a lead's spawn request names: by its category first, as the lead is told to name
 * it, else the only specialist on the model it asks for.
 */
export const teamRoleFor = (
  team: Team,
  request: { readonly role: string; readonly model: string; readonly provider?: ProviderId | undefined },
): TeamRole | undefined => {
  const specialists = teamSpecialists(team);
  const named = specialists.find((role) => normal(role.name) === normal(request.role));
  if (named !== undefined) return named;
  const onModel = specialists.filter(
    (role) =>
      (role.model === request.model || normal(role.name) === normal(request.model)) &&
      (request.provider === undefined || role.provider === request.provider),
  );
  return onModel.length === 1 ? onModel[0] : undefined;
};

/** The team's role an agent of its thread plays, by the role it was spawned as; the lead's for the lead. */
export const teamRoleOf = (
  team: Team,
  agent: { readonly role: string; readonly parentId?: string | undefined },
): TeamRole | undefined =>
  agent.parentId === undefined
    ? teamLead(team)
    : team.roles.find((role) => normal(role.name) === normal(agent.role));

/** A team ready to start: at least one role, whose names are all different. */
export const teamProblem = (team: Team): string | undefined => {
  if (team.roles.length === 0) return "Add a role";
  const names = team.roles.map((role) => normal(role.name));
  if (new Set(names).size !== names.length) return "Two roles share a name";
  return undefined;
};
