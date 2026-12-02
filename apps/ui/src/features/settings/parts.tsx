import { Button } from "@base-ui/react/button";
import { Switch } from "@base-ui/react/switch";
import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { useAtomValue } from "@effect/atom-react";
import { Monitor, RefreshCw } from "lucide-react";
import { createContext, use, useEffect, useId, useRef, type ReactNode } from "react";

import { machineAtom } from "../../backend/machine.ts";
import { buttonClass } from "../../components/ui/Button.tsx";
import { ScrollArea } from "../../components/ui/ScrollArea.tsx";
import { segmentedTrackClass, toggleClass } from "../../components/ui/Segmented.tsx";
import { keyCaps } from "../../lib/keys.ts";
import { clockTime } from "../../lib/time.ts";

/** The sidebar heading over the page's title, whether the page settles in, and any search jump target. */
export const SettingsPageContext = createContext<{
  group?: string | undefined;
  enter: boolean;
  anchor?: string | undefined;
  anchorSeq?: number | undefined;
}>({
  enter: false,
});

/** The folder of the thread Settings was opened from, for the pages that open on its project. */
export const SettingsProject = createContext<string | undefined>(undefined);

/**
 * A settings page: its title, a line on what it covers when the title doesn't say, and an action
 * for the whole page, over its sections. `perMachine` pages show the driven
 * machine's settings, and say which while it isn't this one.
 */
export function SettingsPage({
  title,
  description,
  action,
  perMachine = false,
  children,
}: {
  /** The page's name, with a tag beside it when it needs one. */
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  perMachine?: boolean;
  children: ReactNode;
}) {
  const driven = useAtomValue(machineAtom);
  const { group, enter, anchor, anchorSeq } = use(SettingsPageContext);
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!anchor) return;
    const root = container.current;
    if (!root) return;
    const target = root.querySelector<HTMLElement>(`[data-setting="${CSS.escape(anchor)}"]`);
    if (!target) return;
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    target.setAttribute("data-setting-highlight", "");
    const timer = setTimeout(() => target.removeAttribute("data-setting-highlight"), 1400);
    return () => {
      clearTimeout(timer);
      target.removeAttribute("data-setting-highlight");
    };
  }, [anchor, anchorSeq]);

  const badge =
    perMachine && driven ? (
      <span className="flex h-6 min-w-0 items-center gap-1.5 rounded-md bg-accent-soft px-2 text-meta font-medium text-fg-primary">
        <Monitor size={12} strokeWidth={1.75} className="shrink-0" />
        <span className="truncate">On {driven.name}</span>
      </span>
    ) : null;
  return (
    <ScrollArea className="h-full">
      <div
        ref={container}
        className={`mx-auto flex max-w-[42rem] flex-col gap-7 px-4 pt-3 pb-[max(env(safe-area-inset-bottom),2rem)] md:gap-8 md:px-10 md:pt-10 md:pb-20 ${
          enter
            ? "transition-[opacity,translate] duration-200 ease-out-soft starting:translate-y-1 starting:opacity-0 motion-reduce:transition-none"
            : ""
        }`}
      >
        {/* The narrow window's top bar already names the page, so there the header may be empty. */}
        <header className={`flex flex-col gap-1 ${description || badge || action ? "" : "max-md:hidden"}`}>
          {group ? <span className="text-meta text-fg-tertiary max-md:hidden">{group}</span> : null}
          {/* The title is hidden there, so the row stays only for what sits beside it. */}
          <div className={`flex min-h-7 items-center gap-2.5 ${badge || action ? "" : "max-md:hidden"}`}>
            <h1 className="flex items-center gap-2 text-heading font-semibold tracking-tight text-fg-primary max-md:hidden">
              {title}
            </h1>
            {badge}
            {action ? <div className="ml-auto flex shrink-0 items-center">{action}</div> : null}
          </div>
          {description ? (
            <p className="max-w-lg text-body leading-relaxed text-fg-tertiary">{description}</p>
          ) : null}
        </header>
        {children}
      </div>
    </ScrollArea>
  );
}

/** A segmented tab bar for pages that group related views (such as Projects or Usage). */
export function SettingsTabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
  trailing,
}: {
  readonly tabs: ReadonlyArray<{ readonly id: T; readonly label: string }>;
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly label: string;
  readonly trailing?: ReactNode;
}) {
  return (
    <div className="-mt-3 flex flex-wrap items-center justify-between gap-2">
      <ToggleGroup
        value={[value]}
        onValueChange={(next) => {
          const picked = tabs.find((each) => each.id === next[0]);
          if (picked) onChange(picked.id);
        }}
        aria-label={label}
        className={`${segmentedTrackClass} w-fit border border-line-subtle`}
      >
        {tabs.map((tab) => (
          <Toggle key={tab.id} value={tab.id} className={toggleClass}>
            {tab.label}
          </Toggle>
        ))}
      </ToggleGroup>
      {trailing ? <div className="flex shrink-0 items-center gap-1.5">{trailing}</div> : null}
    </div>
  );
}

/** Related settings under a heading, with a line under it when the heading needs one, and an action on the right. */
export function SettingsSection({
  id,
  title,
  description,
  action,
  children,
}: {
  id?: string;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      {...(id ? { "data-setting": id } : {})}
      className="flex flex-col gap-2.5 rounded-xl transition-shadow duration-300 data-setting-highlight:ring-2 data-setting-highlight:ring-accent/60 data-setting-highlight:ring-offset-4 data-setting-highlight:ring-offset-surface-panel"
    >
      <div className="flex items-end gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="flex items-center gap-2 text-body font-medium text-fg-primary">{title}</h2>
          {description ? <p className="text-meta leading-relaxed text-fg-tertiary">{description}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A page's Refresh, beside when what it shows was last read. */
export function RefreshAction({
  updatedAt,
  checking,
  onRefresh,
}: {
  updatedAt: number | undefined;
  checking: boolean;
  onRefresh: () => void;
}) {
  return (
    <div className="flex items-center gap-3">
      {updatedAt ? (
        <span className="text-meta text-fg-tertiary tabular-nums max-sm:hidden">
          Updated {clockTime(updatedAt)}
        </span>
      ) : null}
      <Button onClick={onRefresh} disabled={checking} className={buttonClass({ size: "sm" })}>
        <RefreshCw size={13} strokeWidth={1.75} className={checking ? "animate-spin" : ""} />
        {checking ? "Checking…" : "Refresh"}
      </Button>
    </div>
  );
}

/**
 * One setting inside a card: its name, a short line under it when the name isn't enough, and its
 * control on the right (a switch, a menu). `error` says why the last change didn't save. `control`
 * receives the id of the name, for a control with no label of its own.
 */
export function SettingsRow({
  id,
  label,
  hint,
  error,
  control,
  inset = false,
  className,
}: {
  id?: string;
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  control: (labelledBy: string) => ReactNode;
  /** Trims right padding so a quiet select/picker trigger aligns optically with switches. */
  inset?: boolean;
  className?: string;
}) {
  const labelId = useId();
  return (
    <div
      {...(id ? { "data-setting": id } : {})}
      className={`flex min-h-11 items-center gap-4 px-4 py-2 transition-colors duration-300 data-setting-highlight:bg-accent-soft/60 ${inset ? "pr-2.5" : ""} ${className ?? ""}`}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-px">
        <span id={labelId} className="text-body text-fg-primary">
          {label}
        </span>
        {hint ? <span className="text-meta leading-relaxed text-fg-tertiary">{hint}</span> : null}
        {error ? <span className="text-meta leading-relaxed text-error-text">{error}</span> : null}
      </div>
      {control(labelId)}
    </div>
  );
}

/** A card of settings rows, a hairline between each. */
export function SettingsList({ children }: { children: ReactNode }) {
  return <SettingsCard className="flex flex-col divide-y divide-line-subtle">{children}</SettingsCard>;
}

/** A quiet line in place of a page's settings: why there are none, or what to do first. */
export function SettingsNote({
  tone = "quiet",
  children,
}: {
  tone?: "quiet" | "error";
  children: ReactNode;
}) {
  return (
    <SettingsCard
      className={`px-4 py-3.5 text-body leading-relaxed ${tone === "error" ? "text-error-text" : "text-fg-tertiary"}`}
    >
      {children}
    </SettingsCard>
  );
}

/** A setting's on/off switch, named by the element `labelledBy` points at. */
export function SettingsSwitch({
  checked,
  onCheckedChange,
  disabled = false,
  ...name
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
} & ({ labelledBy: string; label?: never } | { label: string; labelledBy?: never })) {
  return (
    <Switch.Root
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      {...(name.labelledBy === undefined
        ? { "aria-label": name.label }
        : { "aria-labelledby": name.labelledBy })}
      className="relative flex h-4.5 w-8 shrink-0 rounded-full bg-line-strong p-0.5 transition-colors duration-200 ease-out-soft outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface-panel data-checked:bg-accent data-disabled:opacity-40"
    >
      <Switch.Thumb className="size-3.5 rounded-full bg-fg-primary shadow-raised transition-[translate,background-color] duration-200 ease-out-soft data-checked:translate-x-3.5 data-checked:bg-accent-fg" />
    </Switch.Root>
  );
}

/** A card that groups settings or previews: a faint fill inside a hairline. */
export function SettingsCard({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={`rounded-lg border border-line-subtle bg-surface-pane ${className ?? ""}`}>
      {children}
    </div>
  );
}

/** A keyboard key, or a combination of them, drawn as keycaps that can be shown pressed. */
export function Keys({
  keys,
  size = "md",
  pressed = false,
}: {
  keys: string;
  size?: "sm" | "md";
  pressed?: boolean;
}) {
  return (
    <span className="flex shrink-0 items-center gap-1">
      {keyCaps(keys).map((key) => (
        <kbd
          key={key}
          className={`grid place-items-center rounded-md border font-sans font-medium transition-[translate,border-width,background-color,color] duration-100 ${
            size === "sm" ? "h-5 min-w-5 px-1 text-caption" : "h-6 min-w-6 px-1.5 text-meta"
          } ${
            pressed
              ? "translate-y-px border-b border-accent bg-accent text-accent-fg"
              : "border-b-2 border-line-strong bg-surface-raised text-fg-secondary"
          }`}
        >
          {key}
        </kbd>
      ))}
    </span>
  );
}
