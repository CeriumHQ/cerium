import { useState } from "react";

import type { HarnessIndicator } from "../threads/Sidebar.tsx";
import { LimitsBody, LimitsRefresh } from "./Limits.tsx";
import { SettingsPage, SettingsTabs } from "./parts.tsx";
import type { SpendRange } from "./spendModel.ts";
import { TokensBody, TokensRangePicker, TokensRefresh } from "./Tokens.tsx";

export type UsageTab = "limits" | "tokens";

const tabs: ReadonlyArray<{ readonly id: UsageTab; readonly label: string }> = [
  { id: "limits", label: "Limits" },
  { id: "tokens", label: "Tokens & cost" },
];

const isUsageTab = (value: string | undefined): value is UsageTab => tabs.some((tab) => tab.id === value);

/** Subscription limits, limit behavior, and token/cost usage across harnesses. */
export function UsageSettings({
  harnesses,
  initialTab,
  tabSeq,
  onOpenHarnesses,
}: {
  harnesses: ReadonlyArray<HarnessIndicator>;
  initialTab?: string | undefined;
  tabSeq?: number | undefined;
  onOpenHarnesses?: () => void;
}) {
  const [state, setState] = useState<{ readonly tab: UsageTab; readonly seq: number | undefined }>({
    tab: isUsageTab(initialTab) ? initialTab : "limits",
    seq: tabSeq,
  });
  if (state.seq !== tabSeq) {
    setState({ tab: isUsageTab(initialTab) ? initialTab : state.tab, seq: tabSeq });
  }
  const tab = state.tab;
  const setTab = (next: UsageTab) => setState({ tab: next, seq: tabSeq });
  const [range, setRange] = useState<SpendRange>("week");

  return (
    <SettingsPage
      perMachine
      title="Usage"
      description="Subscription limits, what happens when a limit runs out, and token usage reported by each harness."
      action={tab === "limits" ? <LimitsRefresh harnesses={harnesses} /> : <TokensRefresh range={range} />}
    >
      <SettingsTabs
        tabs={tabs}
        value={tab}
        onChange={setTab}
        label="Usage views"
        trailing={tab === "tokens" ? <TokensRangePicker range={range} onRangeChange={setRange} /> : undefined}
      />
      {tab === "limits" ? (
        <LimitsBody harnesses={harnesses} {...(onOpenHarnesses ? { onOpenHarnesses } : {})} />
      ) : (
        <TokensBody range={range} />
      )}
    </SettingsPage>
  );
}
