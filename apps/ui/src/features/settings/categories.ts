import type { ComponentType } from "react";

import { DICTATION, WEB } from "../../backend/target.ts";
import { settingsGlyphs, type GlyphProps } from "./glyphs.tsx";

export type SettingsCategory =
  | "general"
  | "appearance"
  | "notifications"
  | "shortcuts"
  | "about"
  | "threads"
  | "capabilities"
  | "teams"
  | "prompts"
  | "harnesses"
  | "projects"
  | "usage"
  | "integrations"
  | "account";

export interface SettingsJump {
  readonly tab?: string | undefined;
  readonly anchor?: string | undefined;
}

export interface SettingsPageInfo {
  readonly id: SettingsCategory;
  readonly label: string;
  /** What the page holds, a phone's list shows under the name. */
  readonly description: string;
  readonly icon: ComponentType<GlyphProps>;
}

const page = (
  id: SettingsCategory,
  label: string,
  description: string,
  icon: ComponentType<GlyphProps>,
  offered = true,
): ReadonlyArray<SettingsPageInfo> => (offered ? [{ id, label, description, icon }] : []);

/** The pages under the headings the sidebar groups them in, each heading a part of Cerium. */
export const settingsGroups: ReadonlyArray<{
  readonly label: string;
  readonly pages: ReadonlyArray<SettingsPageInfo>;
}> = [
  {
    label: "App",
    pages: [
      ...page(
        "general",
        "General",
        WEB
          ? "Composer and message box"
          : DICTATION
            ? "System, composer, dictation, storage"
            : "System, composer and storage",
        settingsGlyphs.general,
      ),
      ...page("appearance", "Appearance", "Theme, mode and display", settingsGlyphs.appearance),
      ...page(
        "notifications",
        "Notifications",
        "Alerts and sounds",
        settingsGlyphs.notifications,
        WEB || (typeof window !== "undefined" && window.cerium?.testNotification !== undefined),
      ),
      ...page("shortcuts", "Shortcuts", "Keyboard shortcuts and rebinds", settingsGlyphs.keyboard),
      ...page("about", "Updates & about", "Version, channel and notices", settingsGlyphs.updates),
    ],
  },
  {
    label: "Agents",
    pages: [
      ...page("threads", "Threads", "Models, access, titles and inbox", settingsGlyphs.threads),
      ...page(
        "capabilities",
        "Capabilities",
        "Advisor, effort router, computer use",
        settingsGlyphs.capabilities,
      ),
      ...page("teams", "Teams", "Roles mapped to models", settingsGlyphs.teams),
      ...page("prompts", "Prompts", "Text and commands on /", settingsGlyphs.prompts),
    ],
  },
  {
    label: "Workspace",
    pages: [
      ...page("harnesses", "Harnesses", "Installed CLIs and sign-ins", settingsGlyphs.harnesses),
      ...page("projects", "Projects", "Scripts, instructions, MCP and skills", settingsGlyphs.projects),
      ...page("usage", "Usage", "Limits, tokens and cost", settingsGlyphs.usage),
      ...page("integrations", "Integrations", "GitHub and external MCP", settingsGlyphs.integrations),
    ],
  },
  {
    label: "Account",
    pages: [...page("account", "Account", "Sign-in, devices and synced data", settingsGlyphs.account)],
  },
];

/** Every page in the sidebar's order, which the arrow keys step through. */
export const settingsPageList = settingsGroups.flatMap((group) => group.pages);

export const settingsGroupOf = (id: SettingsCategory) =>
  settingsGroups.find((group) => group.pages.some((each) => each.id === id));

/** The pages this window offers, which the command palette lists to jump to, each with its heading. */
export const settingsPages: ReadonlyArray<SettingsPageInfo & { readonly group: string }> =
  settingsGroups.flatMap((group) => group.pages.map((each) => ({ ...each, group: group.label })));

/** A page's name, as the narrow window's top bar shows it over the page. */
export const settingsLabel = (category: SettingsCategory) =>
  settingsPageList.find((each) => each.id === category)?.label ?? "Settings";
