// How Settings → Limits words a harness's meters. How a meter is graded, paced and worded is shared
// with the backend's limit warnings, so it lives in packages/protocol/src/usage.ts.
export {
  leftLabel,
  leftPercent,
  meterLevel,
  paceOf,
  resetLabel,
  runsOutLabel,
  spendLabel,
  type Pace,
} from "@cerium/protocol";

import {
  leftPercent,
  runsOutLabel,
  type ProviderId,
  type Pace,
  type ProviderUsage,
  type UsageMeter,
} from "@cerium/protocol";

/**
 * When a subscription's limits last reset, to the minute: the start of its longest window that
 * reports both its length and its next reset. None when no meter does.
 */
export const lastResetOf = (usage: ProviderUsage, now: number): number | undefined => {
  if (usage._tag !== "Subscribed") return undefined;
  const longest = usage.meters
    .filter((meter) => meter.resetsAt !== undefined && meter.windowMinutes !== undefined)
    .sort((a, b) => b.windowMinutes! - a.windowMinutes!)[0];
  if (longest?.resetsAt === undefined || longest.windowMinutes === undefined) return undefined;
  const start = Math.floor((longest.resetsAt - longest.windowMinutes * 60_000) / 60_000) * 60_000;
  return start < now ? start : undefined;
};

/** How much of a meter is used, rounded for display. */
export const usedLabel = (meter: UsageMeter): string => `${Math.round(meter.usedPercent)}% used`;

/** What would be left now at an even pace through the window, from 0 to 100. */
export const evenLeft = (pace: Pace): number => Math.round(100 - pace.elapsed);

/** How a meter stands against an even pace: "23% to spare", "11% over pace", "On pace". */
export const paceLabel = (meter: UsageMeter, pace: Pace): string => {
  const spare = Math.round(leftPercent(meter) - (100 - pace.elapsed));
  if (spare > 0) return `${spare}% to spare`;
  if (spare < 0) return `${-spare}% over pace`;
  return "On pace";
};

export const forecastStatus = (provider: ProviderId, pace: Pace | undefined, now: number) => {
  if (!pace?.fast || pace.runsOutAt === undefined) return undefined;
  const text = runsOutLabel(pace.runsOutAt, now);
  if (provider !== "codex") return { text };
  return {
    text: `${text} at this rate`,
    tip: `Based on average usage since the last reset. ${Math.round(pace.elapsed)}% of the limit window has elapsed.`,
  };
};

/** How many of a bar's segments stay lit: a meter with anything left keeps at least one. */
export const litSegments = (meter: UsageMeter, segments: number): number => {
  const left = leftPercent(meter);
  return left > 0 ? Math.max(1, Math.round((left / 100) * segments)) : 0;
};

/** The reset's full date and time, for its tooltip: the date alone when the harness names only the day. */
export const resetMoment = (resetsAt: number, dayOnly = false): string =>
  new Date(resetsAt).toLocaleString(
    [],
    dayOnly
      ? { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }
      : { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" },
  );

/** Plans whose ids don't read as their names. */
const planNames: Record<string, string> = {
  go: "Go",
  supergrok: "SuperGrok",
  prolite: "Pro Lite",
  promax: "Pro Max",
  ent26: "Enterprise",
  enterprise_cbp_automation: "Enterprise",
  enterprise_cbp_usage_based: "Enterprise",
  self_serve_business_prolite: "Business",
  self_serve_business_usage_based: "Business",
};

/** A plan's id as its name: "max" → "Max", "edu_plus" → "Edu Plus". */
export const planName = (plan: string): string =>
  planNames[plan] ??
  plan
    .split(/[_\s-]+/u)
    .filter((word) => word !== "")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
