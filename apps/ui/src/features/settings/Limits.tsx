import { Button } from "@base-ui/react/button";

import { buttonClass } from "../../components/ui/Button.tsx";
import type {
  ComboSpend,
  ProviderId,
  ProviderUsage,
  SpendReport,
  UsageMeter,
  UsageSnapshot,
} from "@cerium/protocol";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { Fragment, useEffect, useState, type CSSProperties, type ReactNode } from "react";

import { machineAtom } from "../../backend/machine.ts";
import { spendSinceAtom } from "../../backend/spend.ts";
import { usageAtom } from "../../backend/usage.ts";
import { ProviderLogo } from "../../components/ProviderLogo.tsx";
import { InfoTip } from "../../components/ui/InfoTip.tsx";
import { Tooltip } from "../../components/ui/Tooltip.tsx";
import { modelLabel } from "../../backend/view.ts";
import { effortLabel, speedLabel, useModels } from "../composer/models.ts";
import { harnessName } from "./Harnesses.tsx";
import type { HarnessIndicator } from "../threads/Sidebar.tsx";
import { readyProviders } from "./ModelGroups.tsx";
import { RefreshAction, SettingsCard, SettingsList, SettingsNote, SettingsPage } from "./parts.tsx";
import { OnLimitRow } from "./General.tsx";
import { tokenLabel, tokensOf } from "./spendModel.ts";
import {
  evenLeft,
  forecastStatus,
  lastResetOf,
  leftLabel,
  litSegments,
  meterLevel,
  paceLabel,
  paceOf,
  planName,
  resetLabel,
  resetMoment,
  spendLabel,
} from "./usageModel.ts";

/** Ticks twice a minute, so "Resets in 4 min" and the time bands keep up. */
function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** Subscription limits body + limit policy, rendered inside Usage → Limits. */
export function LimitsBody({
  harnesses,
  onOpenHarnesses,
}: {
  harnesses: ReadonlyArray<HarnessIndicator>;
  onOpenHarnesses?: () => void;
}) {
  const result = useAtomValue(usageAtom);
  const driven = useAtomValue(machineAtom);
  const now = useNow();

  const snapshot = AsyncResult.getOrElse(result, (): UsageSnapshot | undefined => undefined);
  const checkingHarnesses = harnesses.every((harness) => harness.state === "unsupported");
  const ready = readyProviders(harnesses);
  const usage =
    checkingHarnesses || snapshot === undefined || (snapshot.usage.length === 0 && snapshot.checking)
      ? undefined
      : snapshot.usage.filter((each) => ready.has(each.provider));
  const paced = usage?.some(
    (each) => each._tag === "Subscribed" && each.meters.some((meter) => paceOf(meter, now) !== undefined),
  );

  return (
    <div className="flex flex-col gap-4">
      <SettingsList>
        <OnLimitRow />
      </SettingsList>
      <div id="usage-limits" data-setting="usage-limits" className="flex flex-col gap-2.5">
        {AsyncResult.isFailure(result) && snapshot === undefined ? (
          <SettingsNote tone="error">
            {driven
              ? `Couldn't read the usage on ${driven.name}. It may need a newer Cerium.`
              : "Couldn't read the usage. Try again in a moment."}
          </SettingsNote>
        ) : usage === undefined ? (
          <LoadingCard />
        ) : usage.length === 0 ? (
          <NoSubscriptions {...(onOpenHarnesses ? { onOpenHarnesses } : {})} />
        ) : (
          usage.map((each) => <ProviderCard key={each.provider} usage={each} now={now} />)
        )}
        {paced ? (
          <p className="flex items-center gap-2 text-meta text-fg-tertiary">
            <PaceMark />
            Where you'd be at an even pace. Stay right of it and the limit lasts until it resets.
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** Refresh control for the Limits tab, wired into Usage's page header. */
export function LimitsRefresh({ harnesses }: { harnesses: ReadonlyArray<HarnessIndicator> }) {
  const result = useAtomValue(usageAtom);
  const refresh = useAtomRefresh(usageAtom);
  const snapshot = AsyncResult.getOrElse(result, (): UsageSnapshot | undefined => undefined);
  const ready = readyProviders(harnesses);
  const checking = snapshot === undefined ? result.waiting : snapshot.checking;
  const usage = snapshot?.usage.filter((each) => ready.has(each.provider));
  const checkedAt = usage
    ?.flatMap((each) => (each._tag === "Subscribed" ? [each.checkedAt] : []))
    .reduce((latest, at) => Math.max(latest, at), 0);
  return <RefreshAction updatedAt={checkedAt} checking={checking} onRefresh={refresh} />;
}

/** What's left of each subscription's limits. */
export function LimitsSettings({
  harnesses,
  onOpenHarnesses,
}: {
  harnesses: ReadonlyArray<HarnessIndicator>;
  onOpenHarnesses?: () => void;
}) {
  return (
    <SettingsPage
      perMachine
      title="Limits"
      description="As each harness reports them. API keys have none."
      action={<LimitsRefresh harnesses={harnesses} />}
    >
      <LimitsBody harnesses={harnesses} {...(onOpenHarnesses ? { onOpenHarnesses } : {})} />
    </SettingsPage>
  );
}

/** Meters side by side, at most this many to a row. */
const COLUMNS = 3;

/**
 * A harness's logo, name and plan, over its meters: side by side in columns, or across the whole
 * row when it has just the one. Narrow cards stack them.
 */
function ProviderCard({ usage, now }: { usage: ProviderUsage; now: number }) {
  const name = harnessName[usage.provider];
  const credits = usage._tag === "Subscribed" ? usage.resetCredits : undefined;
  const start = lastResetOf(usage, now);
  return (
    <SettingsCard className="@container">
      <div className="flex items-center gap-2.5 px-4 py-3">
        <ProviderLogo provider={usage.provider} size={15} className="shrink-0 text-fg-primary" />
        <span className="min-w-0 flex-1 truncate text-reading font-medium text-fg-primary">{name}</span>
        {credits ? (
          <span className="flex shrink-0 items-center gap-1.5 text-meta text-fg-tertiary tabular-nums">
            {credits} free reset{credits === 1 ? "" : "s"}
            <InfoTip label="About free resets">
              {name} grants these. Each one restores your limits once; use one from {name} when you hit a
              limit.
            </InfoTip>
          </span>
        ) : null}
        {usage._tag === "Subscribed" && usage.plan ? (
          <span className="shrink-0 rounded-full border border-line-subtle px-2 py-px text-caption font-medium text-fg-secondary">
            {planName(usage.plan)}
          </span>
        ) : null}
      </div>
      {usage._tag === "UsageUnreadable" ? (
        <p className="border-t border-line-subtle px-4 py-3 text-meta leading-relaxed text-fg-tertiary">
          {usage.message}
        </p>
      ) : usage.meters.length === 0 ? (
        <p className="border-t border-line-subtle px-4 py-3 text-meta text-fg-tertiary">
          Your plan reports no limits right now.
        </p>
      ) : usage.meters.length === 1 ? (
        <div className="border-t border-line-subtle">
          <Meter meter={usage.meters[0]!} now={now} wide provider={usage.provider} credits={credits} />
        </div>
      ) : (
        <ul
          className="grid border-t border-line-subtle @lg:flex @lg:flex-wrap"
          style={{ "--meter-width": `${100 / COLUMNS}%` } as CSSProperties}
        >
          {usage.meters.map((meter, index) => (
            <li
              key={`${index}:${meter.label}`}
              className={`min-w-0 border-line-subtle @lg:flex-[1_0_var(--meter-width)] ${index > 0 ? "border-t" : ""} ${
                index % COLUMNS !== 0 ? "@lg:border-l" : ""
              } ${index > 0 && index < COLUMNS ? "@lg:border-t-0" : ""}`}
            >
              <Meter meter={meter} now={now} provider={usage.provider} credits={credits} />
            </li>
          ))}
        </ul>
      )}
      {start === undefined ? null : <WindowShares provider={usage.provider} start={start} />}
      {usage._tag === "Subscribed" && usage.refreshError ? (
        <p className="flex items-start gap-2 border-t border-line-subtle px-4 py-2.5 text-meta leading-relaxed text-fg-tertiary">
          <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-attention" />
          <span>
            Couldn't refresh: {usage.refreshError} These are from{" "}
            {new Date(usage.checkedAt).toLocaleTimeString([], {
              hour: "numeric",
              minute: "2-digit",
            })}
            .
          </span>
        </p>
      ) : null}
    </SettingsCard>
  );
}

/** The combos named in the legend; the rest share one segment. */
const SHOWN = 3;
/** Each named combo's tone, biggest first, then the rest's: one ink, fading. */
const shareTone = ["bg-fg-primary", "bg-fg-primary/55", "bg-fg-primary/30", "bg-fg-primary/14"] as const;

const percentLabel = (share: number): string => (share < 1 ? "<1%" : `${Math.round(share)}%`);

/** A combo's effort and speed as words; the usual speed goes unsaid. */
const comboDetail = (combo: ComboSpend): string =>
  [
    ...(combo.effort === undefined ? [] : [effortLabel[combo.effort]]),
    ...(combo.speed === undefined || combo.speed === "standard" ? [] : [speedLabel[combo.speed]]),
  ].join(" · ");

interface Share {
  readonly key: string;
  readonly name: string;
  readonly detail: string;
  /** In percent of the window's tokens. */
  readonly share: number;
  /** The combos folded into the rest, for its tooltip. */
  readonly folded?: ReadonlyArray<ComboSpend & { share: number }>;
}

/**
 * Where the window's use went since it reset: one bar split by combo (model, effort and speed) in
 * the meters' segments, over a legend of the biggest few. Hidden while it reads or when nothing ran.
 */
function WindowShares({ provider, start }: { provider: ProviderId; start: number }) {
  const report = AsyncResult.getOrElse(
    useAtomValue(spendSinceAtom(start)),
    (): SpendReport | undefined => undefined,
  );
  const [focus, setFocus] = useState<string>();
  const models = useModels();
  const combos = (report?.combos ?? [])
    .filter((each) => each.provider === provider && tokensOf(each) > 0)
    .sort((a, b) => tokensOf(b) - tokensOf(a));
  const total = combos.reduce((sum, each) => sum + tokensOf(each), 0);
  if (total === 0) return null;
  const percentOf = (combo: ComboSpend) => (tokensOf(combo) / total) * 100;
  // A lone leftover keeps its own name rather than reading as "1 more".
  const named = combos.length <= SHOWN + 1 ? combos : combos.slice(0, SHOWN);
  const rest = combos.slice(named.length).map((each) => ({ ...each, share: percentOf(each) }));
  const shares: ReadonlyArray<Share> = [
    ...named.map((each) => ({
      key: `${each.model}\n${each.effort ?? ""}\n${each.speed ?? ""}`,
      name: modelLabel(models, provider, each.model),
      detail: comboDetail(each),
      share: percentOf(each),
    })),
    ...(rest.length === 0
      ? []
      : [
          {
            key: "rest",
            name: `${rest.length} more`,
            detail: "",
            share: rest.reduce((sum, each) => sum + each.share, 0),
            folded: rest,
          },
        ]),
  ];
  const toneOf = (index: number) => shareTone[shares[index]!.folded ? 3 : Math.min(index, 2)];

  return (
    <div className="flex flex-col gap-3 border-t border-line-subtle p-4">
      <div className="flex items-baseline gap-3 text-meta">
        <span className="text-fg-tertiary">Where it went</span>
        <span className="ml-auto truncate text-fg-tertiary tabular-nums">
          {tokenLabel(total)} tokens since{" "}
          {new Date(start).toLocaleString([], {
            weekday: "short",
            hour: "numeric",
            minute: "2-digit",
          })}
        </span>
      </div>
      <div aria-hidden className="flex h-[7px] gap-0.5">
        {shares.map((each, index) => (
          <span
            key={each.key}
            className={`h-full min-w-[3px] rounded-[2px] transition-opacity duration-200 ${toneOf(index)} ${
              focus !== undefined && focus !== each.key ? "opacity-25" : ""
            }`}
            style={{ flexGrow: each.share, flexBasis: 0 }}
          />
        ))}
      </div>
      <ul className="grid gap-x-6 gap-y-1.5 @lg:grid-cols-2">
        {shares.map((each, index) => {
          const row = (
            <li
              className="flex min-w-0 items-center gap-2.5 py-0.5"
              onPointerEnter={() => setFocus(each.key)}
              onPointerLeave={() => setFocus(undefined)}
            >
              <span aria-hidden className={`size-2 shrink-0 rounded-[2px] ${toneOf(index)}`} />
              <span className="flex min-w-0 flex-1 items-baseline gap-2">
                <span
                  className={`truncate text-body ${
                    index === 0 && !each.folded ? "font-medium text-fg-primary" : "text-fg-secondary"
                  }`}
                >
                  {each.name}
                </span>
                {each.detail ? (
                  <span className="shrink-0 truncate text-meta text-fg-tertiary">{each.detail}</span>
                ) : null}
              </span>
              <span
                className={`shrink-0 text-body tabular-nums ${index === 0 && !each.folded ? "text-fg-primary" : "text-fg-secondary"}`}
              >
                {percentLabel(each.share)}
              </span>
            </li>
          );
          return each.folded ? (
            <Tooltip
              key={each.key}
              side="bottom"
              label={
                <span className="flex flex-col gap-0.5">
                  {each.folded.map((combo) => (
                    <span
                      key={`${combo.model}\n${combo.effort ?? ""}\n${combo.speed ?? ""}`}
                      className="flex gap-3"
                    >
                      <span className="min-w-0 flex-1 truncate">
                        {modelLabel(models, provider, combo.model)}
                        {comboDetail(combo) ? (
                          <span className="text-fg-tertiary"> · {comboDetail(combo)}</span>
                        ) : null}
                      </span>
                      <span className="shrink-0 text-fg-secondary tabular-nums">
                        {percentLabel(combo.share)}
                      </span>
                    </span>
                  ))}
                </span>
              }
            >
              {row}
            </Tooltip>
          ) : (
            <Fragment key={each.key}>{row}</Fragment>
          );
        })}
      </ul>
    </div>
  );
}

const litTone = { normal: "bg-fg-primary", warning: "bg-attention", critical: "bg-error" } as const;
const textTone = {
  normal: "text-fg-primary",
  warning: "text-attention-text",
  critical: "text-error-text",
} as const;
const statusTone = {
  normal: "text-fg-tertiary",
  warning: "text-attention-text",
  critical: "text-error-text",
} as const;

/** The upward caret that marks an even pace, under a bar and in the note that explains it. */
function PaceMark({ className, style }: { className?: string; style?: CSSProperties }) {
  return (
    <svg
      aria-hidden
      width="10"
      height="6"
      viewBox="0 0 10 6"
      className={`shrink-0 fill-fg-tertiary ${className ?? ""}`}
      style={style}
    >
      <path d="M5 0 10 6H0Z" />
    </svg>
  );
}

/**
 * One meter: what's left of it in large type over a bar of segments that go dark as it empties, and
 * when it starts again. Under the bar a caret marks what would be left at an even pace through the
 * window, and the line below says how far ahead or behind that the meter is.
 */
function Meter({
  meter,
  now,
  wide = false,
  provider,
  credits,
}: {
  meter: UsageMeter;
  now: number;
  /** The harness's only meter, laid across the card's whole row. */
  wide?: boolean;
  provider: ProviderId;
  credits: number | undefined;
}) {
  const pace = paceOf(meter, now);
  const level = meterLevel(meter, pace);
  const spent = spendLabel(meter);
  const reached = meter.usedPercent >= 100;
  // Segments about as wide in a column as across the row, wide enough to read as a bar, not dots.
  const segments = wide ? 24 : 12;
  const lit = litSegments(meter, segments);
  const status: { text: string; tip?: string } | undefined =
    reached && credits
      ? { text: `Use a free reset in ${harnessName[provider]} to start again` }
      : (forecastStatus(provider, pace, now) ??
        (meter.usedPercent === 0
          ? { text: "Unused" }
          : pace
            ? {
                text: paceLabel(meter, pace),
                tip: `At an even pace you'd have ${evenLeft(pace)}% left now, with ${Math.round(pace.elapsed)}% of the window gone.`,
              }
            : meter.resetsAt !== undefined && spent
              ? { text: spent }
              : undefined));
  // The headline is what's left; the words "left" go small beside the amount.
  const amount = leftLabel(meter).replace(/ left$/u, "");

  const headline = (
    <div className="flex min-w-0 flex-col gap-2">
      <span className="truncate text-meta text-fg-tertiary">{meter.label}</span>
      {reached ? (
        <span className={`text-[20px] leading-[30px] font-semibold tracking-tight ${textTone[level]}`}>
          {amount}
        </span>
      ) : (
        <span className="flex items-baseline gap-1.5">
          <span
            className={`text-[30px] leading-none font-semibold tracking-tight tabular-nums ${textTone[level]}`}
          >
            {amount}
          </span>
          <span className="text-meta text-fg-tertiary">left</span>
        </span>
      )}
    </div>
  );
  // The words around the bar say what it shows, so it is drawn for the eye only.
  const bar = (
    <div aria-hidden className="relative pb-2.5">
      <div className="grid gap-0.5" style={{ gridTemplateColumns: `repeat(${segments}, minmax(0, 1fr))` }}>
        {Array.from({ length: segments }, (_, index) => (
          <span
            key={index}
            className={`h-[7px] rounded-[2px] transition-colors duration-500 ${index < lit ? litTone[level] : "bg-surface-hover"}`}
          />
        ))}
      </div>
      {pace ? (
        <PaceMark
          className="absolute bottom-0 -translate-x-1/2 transition-[left] duration-500 ease-out-soft"
          style={{ left: `${100 - pace.elapsed}%` }}
        />
      ) : null}
    </div>
  );
  const reset =
    meter.resetsAt !== undefined ? (
      <Tooltip label={resetMoment(meter.resetsAt, meter.resetDayOnly)} side="bottom">
        <span className="min-w-0 truncate">
          {provider === "codex" && !reached ? `${meter.usedPercent}% used · ` : null}
          {resetLabel(meter.resetsAt, now, meter.resetDayOnly)}
        </span>
      </Tooltip>
    ) : (
      <span className="min-w-0 truncate">{spent ?? `${Math.round(meter.usedPercent)}% used`}</span>
    );
  const statusLine = status ? (
    status.tip ? (
      <Tooltip label={status.tip} side="bottom">
        <span className={`min-w-0 ${provider === "codex" ? "" : "truncate"} ${statusTone[level]}`}>
          {status.text}
        </span>
      </Tooltip>
    ) : (
      <span className={`min-w-0 truncate ${statusTone[level]}`}>{status.text}</span>
    )
  ) : null;

  return wide ? (
    <div className="flex flex-col gap-3.5 p-4 @lg:grid @lg:grid-cols-[9.5rem_minmax(0,1fr)] @lg:items-center @lg:gap-6">
      {headline}
      <div className="flex min-w-0 flex-col gap-2">
        {bar}
        <div
          className={`flex items-center gap-x-3 gap-y-0.5 text-meta text-fg-tertiary tabular-nums ${provider === "codex" ? "flex-wrap" : ""}`}
        >
          {reset}
          {statusLine ? <span className="ml-auto flex min-w-0 justify-end">{statusLine}</span> : null}
        </div>
      </div>
    </div>
  ) : (
    <div className="flex min-w-0 flex-col gap-3.5 p-4">
      {headline}
      <div className="flex flex-col gap-2">
        {bar}
        <div className="flex flex-col gap-0.5 text-meta text-fg-tertiary tabular-nums">
          {reset}
          {statusLine}
        </div>
      </div>
    </div>
  );
}

/** Stands in for the cards while the harnesses answer, the first time. */
function LoadingCard() {
  return (
    <SettingsCard className="@container animate-pulse">
      <div aria-hidden className="flex items-center gap-2.5 px-4 py-3.5">
        <span className="size-4 rounded bg-surface-hover" />
        <span className="h-3 w-28 rounded bg-surface-hover" />
      </div>
      <div aria-hidden className="grid border-t border-line-subtle @lg:grid-cols-2">
        {[0, 1].map((cell) => (
          <div
            key={cell}
            className={`flex flex-col gap-3 border-line-subtle p-4 ${cell > 0 ? "border-t @lg:border-t-0 @lg:border-l" : ""}`}
          >
            <span className="h-3 w-24 rounded bg-surface-hover" />
            <span className="h-7 w-20 rounded bg-surface-hover" />
            <span className="h-[7px] rounded-[2px] bg-surface-hover" />
          </div>
        ))}
      </div>
    </SettingsCard>
  );
}

function NoSubscriptions({ onOpenHarnesses }: { onOpenHarnesses?: () => void }) {
  return (
    <SettingsCard className="flex flex-col gap-1 p-4">
      <span className="text-reading font-medium text-fg-primary">No subscriptions to show</span>
      <p className="text-meta leading-relaxed text-fg-tertiary">
        Sign a harness in with a plan, like Claude Max or ChatGPT Plus, to see its limits here.
      </p>
      {onOpenHarnesses ? <LinkButton onClick={onOpenHarnesses}>Open Harnesses</LinkButton> : null}
    </SettingsCard>
  );
}

function LinkButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button onClick={onClick} className={`${buttonClass({ size: "sm" })} mt-1.5 w-fit`}>
      {children}
    </Button>
  );
}
