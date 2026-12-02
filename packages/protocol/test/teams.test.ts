import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";

import { Settings } from "../src/settings.ts";
import {
  teamLead,
  teamProblem,
  teamRoleFor,
  teamRoleOf,
  TeamsSettings,
  teamSpecialists,
  type Team,
} from "../src/teams.ts";

const team: Team = {
  id: "t",
  name: "Ship it",
  roles: [
    { id: "review", name: "Final Review", provider: "codex", model: "gpt", review: true },
    { id: "plan", name: "Planning", provider: "claude", model: "fable" },
    { id: "design", name: "Design", provider: "claude", model: "opus" },
    { id: "copy", name: "Copy", provider: "antigravity", model: "gemini" },
  ],
};

describe("teams", () => {
  it("leads with the role marked, else the first that doesn't review", () => {
    expect(teamLead(team)?.name).toBe("Planning");
    expect(teamLead({ ...team, lead: "design" })?.name).toBe("Design");
    expect(teamLead({ ...team, lead: "gone" })?.name).toBe("Planning");
    expect(teamSpecialists(team).map((role) => role.name)).toEqual(["Final Review", "Design", "Copy"]);
  });

  it("finds the specialist a spawn names, by category first, else by its only model", () => {
    expect(teamRoleFor(team, { role: " design ", model: "anything" })?.id).toBe("design");
    expect(teamRoleFor(team, { role: "writer", model: "gemini" })?.id).toBe("copy");
    expect(teamRoleFor(team, { role: "writer", model: "gemini", provider: "codex" })).toBeUndefined();
    // Two specialists on one model can't be told apart by it.
    const twins: Team = {
      ...team,
      roles: [...team.roles, { id: "docs", name: "Docs", provider: "antigravity", model: "gemini" }],
    };
    expect(teamRoleFor(twins, { role: "writer", model: "gemini" })).toBeUndefined();
    // The lead's own category isn't a specialist's.
    expect(teamRoleFor(team, { role: "Planning", model: "fable" })).toBeUndefined();
  });

  it("names the role an agent plays: the lead's for the lead, else its spawned role", () => {
    expect(teamRoleOf(team, { role: "lead" })?.id).toBe("plan");
    expect(teamRoleOf(team, { role: "copy", parentId: "lead" })?.id).toBe("copy");
    expect(teamRoleOf(team, { role: "helper", parentId: "lead" })).toBeUndefined();
  });

  it("says what keeps a team from starting", () => {
    expect(teamProblem(team)).toBeUndefined();
    expect(teamProblem({ ...team, roles: [] })).toBe("Add a role");
    expect(
      teamProblem({
        ...team,
        roles: [...team.roles, { id: "x", name: "design", provider: "claude", model: "opus" }],
      }),
    ).toBe("Two roles share a name");
  });

  it("decodes settings without teams, and keeps the good teams of a list with a bad one", () => {
    const settings = Schema.decodeUnknownSync(Settings)({});
    expect(settings.teams).toEqual({ teams: [] });
    const decoded = Schema.decodeUnknownSync(TeamsSettings)({
      teams: [team, { id: "bad", name: "", roles: [] }],
    });
    expect(decoded.teams.map((each) => each.id)).toEqual(["t"]);
  });
});
