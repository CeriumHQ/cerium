import { WEB } from "../../backend/target.ts";
import { GitHubRow } from "../github/GitHubSettings.tsx";
import { ExternalMcpSection } from "./Assistants.tsx";
import { useDiscordPresenceAvailable } from "./discord.ts";
import { DiscordSection } from "./General.tsx";
import { SettingsList, SettingsPage, SettingsSection } from "./parts.tsx";

/** Connections to external apps and services: GitHub CLI, Discord Rich Presence, and External MCP clients. */
export function IntegrationsSettings({ onOpenAccount }: { onOpenAccount?: () => void }) {
  const discordAvailable = useDiscordPresenceAvailable();
  return (
    <SettingsPage
      perMachine
      title="Integrations"
      description={
        WEB || !discordAvailable
          ? "Connect Cerium with GitHub and external MCP clients."
          : "Connect Cerium with GitHub, Discord, and external MCP clients."
      }
    >
      <SettingsSection
        id="github"
        title="GitHub"
        description="Pull requests and issues go through GitHub's own CLI, which keeps its sign-in."
      >
        <SettingsList>
          <GitHubRow />
        </SettingsList>
      </SettingsSection>
      {WEB || !discordAvailable ? null : <DiscordSection />}
      <ExternalMcpSection {...(onOpenAccount ? { onOpenAccount } : {})} />
    </SettingsPage>
  );
}
