import type { HarnessIndicator } from "../threads/Sidebar.tsx";
import { AdvisorRows } from "./Advisor.tsx";
import { useLeadModel } from "./Agents.tsx";
import { ComputerUseSection } from "./ComputerUse.tsx";
import { EffortRouterSection } from "./EffortRouter.tsx";
import { SettingsList, SettingsPage, SettingsSection } from "./parts.tsx";

/** Optional helpers and capabilities agents can use on this computer: Advisor, Effort router, and Computer use. */
export function CapabilitiesSettings({ harnesses }: { harnesses: ReadonlyArray<HarnessIndicator> }) {
  const { models, model } = useLeadModel(harnesses);
  return (
    <SettingsPage
      perMachine
      title="Capabilities"
      description="Optional tools and helpers agents can use on this computer. Changes apply to agents started after."
    >
      <SettingsSection
        id="advisor"
        title="Advisor"
        description="A second opinion agents can ask when they're stuck."
      >
        <SettingsList>
          <AdvisorRows models={models} harnesses={harnesses} leadModel={model} />
        </SettingsList>
      </SettingsSection>
      <EffortRouterSection />
      <ComputerUseSection />
    </SettingsPage>
  );
}
