import { Button } from "@base-ui/react/button";
import { Menu } from "@base-ui/react/menu";
import type { AccountState, DeviceInfo } from "@cerium/protocol";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { Check } from "lucide-react";
import type { RefObject } from "react";

import { accountAtom } from "../../backend/atoms.ts";
import { connectionAtom } from "../../backend/client.ts";
import { machineAtom, type DrivenMachine } from "../../backend/machine.ts";
import { WEB } from "../../backend/target.ts";
import { menuPopupClass, PhoneScrim, phoneSheetPositioner } from "../../components/ui/Menu.tsx";
import { Tooltip } from "../../components/ui/Tooltip.tsx";
import { DeviceIcon } from "../account/DeviceIcon.tsx";
import { machinePlatform, thisDevice, whyUnreachable } from "../account/model.ts";

const signedOut: AccountState = { _tag: "SignedOut" };

/** Whether the new-thread composer has more than one computer (or on web, a computer) to pick from. */
export const hasDevicePicker = (
  account: AccountState,
  driven: DrivenMachine | undefined,
  web: boolean = WEB,
): boolean => {
  if (account._tag !== "SignedIn") return false;
  const others = account.devices.filter(
    (device) => device.kind === "desktop" && device.id !== account.deviceId,
  );
  return others.length > 0 || (!web && driven !== undefined);
};

export function useHasDevicePicker(): boolean {
  const account = AsyncResult.getOrElse(useAtomValue(accountAtom), (): AccountState => signedOut);
  const driven = useAtomValue(machineAtom);
  return hasDevicePicker(account, driven);
}

/**
 * Chooses which of the account's computers a new thread runs on. Shown only in a new thread's
 * composer once the account has another computer (or on web, once it has any computer).
 */
export function DevicePicker({
  onChoose,
  open,
  onOpenChange,
  returnFocus,
  web = WEB,
}: {
  readonly onChoose: (machine: DrivenMachine | undefined) => void;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly returnFocus?: RefObject<HTMLElement | null>;
  readonly web?: boolean;
}) {
  const account = AsyncResult.getOrElse(useAtomValue(accountAtom), (): AccountState => signedOut);
  const driven = useAtomValue(machineAtom);
  const connection = useAtomValue(connectionAtom);
  if (!hasDevicePicker(account, driven, web) || account._tag !== "SignedIn") return null;

  const self = thisDevice(account);
  const others = account.devices.filter(
    (device) => device.kind === "desktop" && device.id !== account.deviceId,
  );
  const label = driven?.name ?? (web ? "Choose a computer" : (self?.name ?? "This computer"));
  const elsewhere = driven !== undefined && !web;
  const driving = driven?.id ?? (web ? "" : account.deviceId);
  const selected = account.devices.find((device) => device.id === driving);
  const degraded = driven !== undefined && (connection === "reconnecting" || connection === "unreachable");

  const choose = (id: string) => {
    if (!web && id === account.deviceId) {
      onChoose(undefined);
      return;
    }
    const device = others.find((other) => other.id === id);
    if (device !== undefined && whyUnreachable(device) === undefined) {
      onChoose({ id: device.id, name: device.name });
    }
  };

  return (
    <Menu.Root
      {...(open === undefined ? {} : { open })}
      {...(onOpenChange === undefined ? {} : { onOpenChange })}
    >
      <Tooltip label={`Runs on ${label}`}>
        <Menu.Trigger
          render={
            <Button
              aria-label={`Device: ${label}`}
              className={`relative flex h-8 max-w-44 min-w-0 items-center gap-1.5 rounded-full px-2.5 text-meta whitespace-nowrap transition-colors select-none hover:bg-surface-hover data-popup-open:bg-surface-active pointer-coarse:h-10 max-md:h-10 ${
                elsewhere ? "text-fg-primary" : "text-fg-secondary hover:text-fg-primary"
              }`}
            />
          }
        >
          <DeviceIcon device={selected} size={13} strokeWidth={1.75} className="shrink-0" />
          <span className="truncate font-medium">{label}</span>
          {degraded ? (
            <span
              aria-hidden
              className={`size-1.5 shrink-0 rounded-full ${
                connection === "reconnecting"
                  ? "animate-[pulse_1.6s_ease-in-out_infinite] bg-attention motion-reduce:animate-none"
                  : "ring-1 ring-fg-disabled"
              }`}
            />
          ) : null}
        </Menu.Trigger>
      </Tooltip>
      <Menu.Portal>
        <PhoneScrim />
        <Menu.Positioner
          side="top"
          align="start"
          sideOffset={6}
          className={`z-50 outline-none ${phoneSheetPositioner}`}
        >
          <Menu.Popup
            {...(returnFocus ? { finalFocus: returnFocus } : {})}
            className={`${menuPopupClass} w-64`}
          >
            <Menu.Group>
              <Menu.GroupLabel className="px-2 pt-1.5 pb-1 text-caption font-medium text-fg-tertiary select-none">
                Run on
              </Menu.GroupLabel>
              <Menu.RadioGroup value={driving} onValueChange={(id: string) => choose(id)}>
                {self && !web ? (
                  <DeviceItem device={self} detail={`This computer · ${machinePlatform(self)}`} />
                ) : null}
                {others.map((device) => {
                  const reason = whyUnreachable(device);
                  return (
                    <DeviceItem
                      key={device.id}
                      device={device}
                      detail={reason ?? machinePlatform(device)}
                      reachable={reason === undefined}
                      attention={reason !== undefined && device.online}
                      disabled={reason !== undefined && device.id !== driven?.id}
                    />
                  );
                })}
              </Menu.RadioGroup>
            </Menu.Group>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

function DeviceItem({
  device,
  detail,
  reachable = false,
  attention = false,
  disabled = false,
}: {
  readonly device: DeviceInfo;
  readonly detail: string;
  readonly reachable?: boolean;
  readonly attention?: boolean;
  readonly disabled?: boolean;
}) {
  return (
    <Menu.RadioItem
      value={device.id}
      disabled={disabled}
      closeOnClick
      className="group relative flex cursor-default items-center gap-2.5 rounded-lg py-1.5 pr-8 pl-2 outline-none select-none data-highlighted:bg-surface-hover"
    >
      <DeviceIcon
        device={device}
        size={15}
        strokeWidth={1.75}
        className="shrink-0 text-fg-tertiary group-data-disabled:opacity-40"
      />
      <span className="flex min-w-0 flex-col">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-body text-fg-primary group-data-disabled:opacity-40">
            {device.name}
          </span>
          {reachable ? <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden /> : null}
        </span>
        <span className={`truncate text-caption ${attention ? "text-attention-text" : "text-fg-tertiary"}`}>
          {reachable ? <span className="sr-only">Online, </span> : null}
          {detail}
        </span>
      </span>
      <Menu.RadioItemIndicator className="absolute right-2.5 text-fg-secondary">
        <Check size={14} strokeWidth={2} />
      </Menu.RadioItemIndicator>
    </Menu.RadioItem>
  );
}
