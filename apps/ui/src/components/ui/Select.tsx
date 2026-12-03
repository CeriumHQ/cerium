import { Select as BaseSelect } from "@base-ui/react/select";
import { Check, ChevronDown, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

// Cerium-styled parts over Base UI's Select. Compose them like Base UI's own anatomy.

export const SelectRoot = BaseSelect.Root;
export const SelectGroup = BaseSelect.Group;

/** The toolbar trigger's look, for other primitives' triggers that sit beside it. */
export const triggerClass =
  "flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-meta whitespace-nowrap text-fg-secondary transition-colors select-none hover:bg-surface-hover hover:text-fg-primary data-popup-open:bg-surface-active data-popup-open:text-fg-primary";

/** A compact, quiet trigger for toolbars: content, then a small chevron. */
export function SelectTrigger({ children, label }: { children: ReactNode; label: string }) {
  return (
    <BaseSelect.Trigger aria-label={label} className={triggerClass}>
      {children}
      <BaseSelect.Icon className="text-fg-tertiary">
        <ChevronDown size={12} strokeWidth={2} />
      </BaseSelect.Icon>
    </BaseSelect.Trigger>
  );
}

/** `footer` stays in view below the list while a long list scrolls. It opens above its trigger unless `side` says below. */
export function SelectPopup({
  children,
  footer,
  side = "top",
}: {
  children: ReactNode;
  footer?: ReactNode;
  side?: "top" | "bottom";
}) {
  return (
    <BaseSelect.Portal>
      <BaseSelect.Backdrop className="phone-sheet-scrim" />
      <BaseSelect.Positioner
        side={side}
        sideOffset={6}
        alignItemWithTrigger={false}
        className="z-50 outline-none phone-sheet-positioner"
      >
        <BaseSelect.Popup className="phone-sheet-popup flex max-h-(--available-height) min-w-(--anchor-width) origin-(--transform-origin) flex-col rounded-xl border border-line-subtle bg-surface-overlay p-1 text-fg-primary shadow-overlay backdrop-blur-2xl transition-[opacity,scale] duration-150 ease-out-soft outline-none data-ending-style:scale-[0.97] data-ending-style:opacity-0 data-starting-style:scale-[0.97] data-starting-style:opacity-0">
          <BaseSelect.List className="min-h-0 overflow-y-auto">{children}</BaseSelect.List>
          {footer ? <div className="shrink-0">{footer}</div> : null}
        </BaseSelect.Popup>
      </BaseSelect.Positioner>
    </BaseSelect.Portal>
  );
}

export function SelectGroupLabel({ children }: { children: ReactNode }) {
  return (
    <BaseSelect.GroupLabel className="flex items-center gap-1.5 px-2 pt-2 pb-1 text-caption font-medium text-fg-tertiary">
      {children}
    </BaseSelect.GroupLabel>
  );
}

export function SelectItem({
  value,
  children,
  icon: Icon,
  description,
  disabled,
}: {
  value: string;
  children: ReactNode;
  icon?: LucideIcon;
  description?: string;
  disabled?: boolean;
}) {
  return (
    <BaseSelect.Item
      value={value}
      {...(disabled ? { disabled } : {})}
      className={`grid cursor-default items-center gap-x-2 rounded-lg px-2 py-1.5 text-body text-fg-secondary outline-none select-none data-highlighted:bg-surface-hover data-highlighted:text-fg-primary data-selected:text-fg-primary data-disabled:opacity-40 max-md:py-2.5 max-md:text-[15px] ${
        Icon ? "grid-cols-[auto_1fr_auto]" : "grid-cols-[1fr_auto]"
      }`}
    >
      {Icon ? (
        <Icon size={14} strokeWidth={1.75} className={`self-start ${description ? "mt-[3px]" : ""}`} />
      ) : null}
      <span className="mr-4 flex min-w-0 flex-col">
        <BaseSelect.ItemText className="truncate">{children}</BaseSelect.ItemText>
        {description ? <span className="truncate text-caption text-fg-tertiary">{description}</span> : null}
      </span>
      <BaseSelect.ItemIndicator>
        <Check size={13} strokeWidth={2.25} />
      </BaseSelect.ItemIndicator>
    </BaseSelect.Item>
  );
}

export function SelectSeparator() {
  return <BaseSelect.Separator className="mx-2 my-1 h-px bg-line-subtle" />;
}
