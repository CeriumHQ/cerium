import { describe, expect, it } from "vite-plus/test";

import { settingsIndex, settingsLabel, settingsPages } from "../src/features/settings/Settings.tsx";

describe("settings navigation and search index", () => {
  it("groups settings into concise categories with unique ids", () => {
    const ids = settingsPages.map((page) => page.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("general");
    expect(ids).toContain("shortcuts");
    expect(ids).toContain("about");
    expect(ids).toContain("capabilities");
    expect(ids).toContain("projects");
    expect(ids).toContain("usage");
    expect(ids).toContain("integrations");
    expect(ids).toContain("account");
    expect(settingsLabel("general")).toBe("General");
    expect(settingsLabel("projects")).toBe("Projects");
  });

  it("maps consolidated settings to their pages, tabs, and anchors", () => {
    const byName = new Map(settingsIndex.map((entry) => [entry.name, entry]));
    const pageIds = new Set(settingsPages.map((page) => page.id));

    for (const entry of settingsIndex) {
      expect(pageIds.has(entry.category)).toBe(true);
    }

    expect(byName.get("Send messages with")).toMatchObject({
      category: "general",
      anchor: "send-key",
    });
    expect(byName.get("Keyboard shortcuts")).toMatchObject({
      category: "shortcuts",
      anchor: "shortcuts",
    });
    expect(byName.get("Check for updates")).toMatchObject({
      category: "about",
      anchor: "updates",
    });
    expect(byName.get("Privacy policy")).toMatchObject({
      category: "about",
      anchor: "privacy-policy",
    });
    expect(byName.get("When a limit runs out")).toMatchObject({
      category: "usage",
      tab: "limits",
      anchor: "limit-policy",
    });
    expect(byName.get("Tokens & cost")).toMatchObject({
      category: "usage",
      tab: "tokens",
      anchor: "tokens-cost",
    });
    expect(byName.get("Project scripts")).toMatchObject({
      category: "projects",
      tab: "scripts",
      anchor: "project-scripts",
    });
    expect(byName.get("Project instructions")).toMatchObject({
      category: "projects",
      tab: "instructions",
      anchor: "project-instructions",
    });
    expect(byName.get("MCP servers")).toMatchObject({
      category: "projects",
      tab: "mcp",
      anchor: "mcp-servers",
    });
    expect(byName.get("Skills")).toMatchObject({
      category: "projects",
      tab: "skills",
      anchor: "skills",
    });
    expect(byName.get("Advisor")).toMatchObject({
      category: "capabilities",
      anchor: "advisor",
    });
    expect(byName.get("OpenRouter key")).toMatchObject({
      category: "capabilities",
      anchor: "openrouter-key",
    });
    expect(byName.get("Let agents use this computer")).toMatchObject({
      category: "capabilities",
      anchor: "computer-use",
    });
    expect(byName.get("GitHub CLI")).toMatchObject({
      category: "integrations",
      anchor: "github",
    });
    expect(byName.get("External MCP")).toMatchObject({
      category: "integrations",
      anchor: "external-mcp",
    });
    expect(byName.get("Devices")).toMatchObject({
      category: "account",
      anchor: "devices",
    });
  });
});
