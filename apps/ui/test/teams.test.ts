import { describe, expect, it } from "@effect/vitest";

import type { ModelInfo, ProviderId, Team } from "@cerium/protocol";

import { rolesWaiting, teamProviders, teamUnready } from "../src/features/teams/teams.ts";

const team: Team = {
  id: "t",
  name: "Ship it",
  lead: "design",
  roles: [
    { id: "plan", name: "Planning", provider: "claude", model: "fable" },
    { id: "design", name: "Design", provider: "claude", model: "opus" },
    { id: "copy", name: "Copy", provider: "antigravity", model: "gemini" },
    { id: "review", name: "Final Review", provider: "codex", model: "gpt", review: true },
  ],
};

const model = (provider: ProviderId, id: string) => ({ provider, id, label: id }) as ModelInfo;
const models = [model("claude", "fable"), model("claude", "opus"), model("antigravity", "gemini")];
const everywhere = new Set<ProviderId>(["claude", "antigravity", "codex"]);

describe("teams in the window", () => {
  it("lists each harness once, the lead's first", () => {
    expect(teamProviders(team)).toEqual(["claude", "antigravity", "codex"]);
    expect(teamProviders({ ...team, lead: "review" })).toEqual(["codex", "claude", "antigravity"]);
  });

  it("says why a team can't start: a harness that can't run, or a model its harness dropped", () => {
    // Codex hasn't listed its models yet, so its role's model isn't judged.
    expect(teamUnready(team, everywhere, models)).toBeUndefined();
    expect(teamUnready(team, new Set<ProviderId>(["claude", "antigravity"]), models)).toBe("Needs Codex");
    expect(teamUnready(team, everywhere, [model("claude", "opus"), ...models.slice(2)])).toBe(
      "Planning's model is gone",
    );
    expect(teamUnready({ ...team, roles: [] }, everywhere, models)).toBe("Add a role");
  });

  it("waits on the specialists no agent plays yet", () => {
    const agents = [{ role: "lead" }, { role: "copy", parentId: "lead" }];
    expect(rolesWaiting(team, agents).map((role) => role.name)).toEqual(["Planning", "Final Review"]);
  });
});
