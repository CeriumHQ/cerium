// @vitest-environment happy-dom

import type { AccountId, AccountState, DeviceId, DeviceInfo } from "@cerium/protocol";
import { MIN_RPC_VERSION } from "@cerium/rpc";
import { RegistryContext } from "@effect/atom-react";
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act, createElement as element } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vite-plus/test";

import { accountAtom } from "../src/backend/atoms.ts";
import { connectionAtom } from "../src/backend/client.ts";
import {
  machineAtom,
  machineToDrive,
  preferredNewThreadMachine,
  rememberNewThreadMachine,
  type DrivenMachine,
} from "../src/backend/machine.ts";
import { DevicePicker, hasDevicePicker } from "../src/features/composer/DevicePicker.tsx";
import type { Draft } from "../src/features/composer/draft.ts";
import { withDraftMachine } from "../src/features/composer/drafts.ts";

const desktop = (id: string, name: string, patch: Partial<DeviceInfo> = {}): DeviceInfo => ({
  id: id as DeviceId,
  name,
  kind: "desktop",
  platform: "darwin",
  channel: "stable",
  version: "1.0.0",
  rpcVersion: MIN_RPC_VERSION,
  online: true,
  createdAt: 0,
  ...patch,
});

const signedIn = (deviceId: string, devices: ReadonlyArray<DeviceInfo>): AccountState => ({
  _tag: "SignedIn",
  account: { id: "acct-1" as AccountId },
  deviceId: deviceId as DeviceId,
  connection: "online",
  devices,
});

describe("preferredNewThreadMachine", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("defaults to this computer on desktop until the user picks another", () => {
    const win = desktop("win", "DESKTOP-WIN", { platform: "win32" });
    const mac = desktop("mac", "M6-Mac.local", { platform: "darwin" });
    const account = signedIn("win", [win, mac]);

    expect(preferredNewThreadMachine(account, false)).toBeUndefined();

    rememberNewThreadMachine("mac" as DeviceId);
    expect(preferredNewThreadMachine(account, false)).toEqual({ id: "mac", name: "M6-Mac.local" });

    rememberNewThreadMachine(undefined);
    expect(preferredNewThreadMachine(account, false)).toBeUndefined();
  });

  it("falls back to this computer on desktop when the remembered computer is offline or outdated", () => {
    const win = desktop("win", "DESKTOP-WIN", { platform: "win32" });
    const offlineMac = desktop("mac", "M6-Mac.local", { online: false });
    const outdatedLinux = desktop("linux", "dev-box", { rpcVersion: MIN_RPC_VERSION - 1 });
    const account = signedIn("win", [win, offlineMac, outdatedLinux]);

    rememberNewThreadMachine("mac" as DeviceId);
    expect(preferredNewThreadMachine(account, false)).toBeUndefined();

    rememberNewThreadMachine("linux" as DeviceId);
    expect(preferredNewThreadMachine(account, false)).toBeUndefined();
  });

  it("picks the remembered desktop on web and falls back to the first reachable desktop", () => {
    const win = desktop("win", "DESKTOP-WIN", { platform: "win32" });
    const mac = desktop("mac", "M6-Mac.local", { platform: "darwin" });
    const browser: DeviceInfo = {
      id: "phone" as DeviceId,
      name: "iPhone",
      kind: "browser",
      platform: "ios",
      channel: "stable",
      version: "1.0.0",
      online: true,
      createdAt: 0,
    };
    const account = signedIn("phone", [browser, win, mac]);

    expect(preferredNewThreadMachine(account, true)).toEqual({ id: "win", name: "DESKTOP-WIN" });

    rememberNewThreadMachine("mac" as DeviceId);
    expect(preferredNewThreadMachine(account, true)).toEqual({ id: "mac", name: "M6-Mac.local" });
    expect(machineToDrive([win, mac])).toEqual({ id: "mac", name: "M6-Mac.local" });

    const macOffline = signedIn("phone", [browser, win, { ...mac, online: false }]);
    expect(preferredNewThreadMachine(macOffline, true)).toEqual({ id: "win", name: "DESKTOP-WIN" });
  });
});

describe("withDraftMachine", () => {
  it("preserves text, model, and access while switching machine and clearing machine-specific paths", () => {
    const draft: Draft = {
      segments: [{ kind: "text", text: "Ship thread-based device picker" }],
      attachments: [],
      start: {
        mode: "work",
        createdAt: 123,
        folder: "C:\\Users\\me\\cerium",
        worktree: true,
        model: "claude:opus",
        effort: "high",
        access: "auto",
      },
    };

    const onMac = withDraftMachine(draft, "work", "mac");
    expect(onMac.segments).toEqual(draft.segments);
    expect(onMac.start).toEqual({
      mode: "work",
      createdAt: 123,
      machine: "mac",
      model: "claude:opus",
      effort: "high",
      access: "auto",
    });

    const backLocal = withDraftMachine(onMac, "work", undefined);
    expect(backLocal.start).toEqual({
      mode: "work",
      createdAt: 123,
      model: "claude:opus",
      effort: "high",
      access: "auto",
    });
    expect("machine" in backLocal.start!).toBe(false);
  });
});

describe("DevicePicker", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const renderPicker = async ({
    account,
    driven,
    onChoose = () => undefined,
    open,
    web = false,
  }: {
    account: AccountState;
    driven?: DrivenMachine | undefined;
    onChoose?: (machine: DrivenMachine | undefined) => void;
    open?: boolean;
    web?: boolean;
  }) => {
    const registry = AtomRegistry.make({
      initialValues: [
        Atom.initialValue(accountAtom, AsyncResult.success(account)),
        Atom.initialValue(machineAtom, driven),
        Atom.initialValue(connectionAtom, "connected"),
      ],
    });
    await act(async () =>
      root.render(
        element(
          RegistryContext,
          { value: registry },
          element(DevicePicker, {
            onChoose,
            web,
            ...(open === undefined ? {} : { open }),
          }),
        ),
      ),
    );
    return registry;
  };

  it("hides when signed out or on a single-computer desktop", async () => {
    const win = desktop("win", "DESKTOP-WIN", { platform: "win32" });
    expect(hasDevicePicker({ _tag: "SignedOut" }, undefined, false)).toBe(false);
    expect(hasDevicePicker(signedIn("win", [win]), undefined, false)).toBe(false);

    const registry = await renderPicker({ account: signedIn("win", [win]) });
    expect(container.querySelector("button")).toBeNull();
    registry.dispose();
  });

  it("shows current device and lets the user choose another reachable desktop", async () => {
    const win = desktop("win", "DESKTOP-WIN", { platform: "win32" });
    const mac = desktop("mac", "M6-Mac.local", { platform: "darwin" });
    const offline = desktop("linux", "Offline-Box", { platform: "linux", online: false });
    const account = signedIn("win", [win, mac, offline]);
    const onChoose = vi.fn<(machine: DrivenMachine | undefined) => void>();

    const registry = await renderPicker({ account, driven: undefined, onChoose, open: true });
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label^="Device:"]');
    expect(trigger?.textContent).toContain("DESKTOP-WIN");

    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining("DESKTOP-WIN"),
      expect.stringContaining("M6-Mac.local"),
      expect.stringContaining("Offline-Box"),
    ]);
    expect(items[2]?.getAttribute("aria-disabled")).toBe("true");

    await act(async () => items[1]?.click());
    expect(onChoose).toHaveBeenCalledWith({ id: "mac", name: "M6-Mac.local" });
    registry.dispose();
  });

  it("switches back to this computer when selected while targeting a remote computer", async () => {
    const win = desktop("win", "DESKTOP-WIN", { platform: "win32" });
    const mac = desktop("mac", "M6-Mac.local", { platform: "darwin" });
    const account = signedIn("win", [win, mac]);
    const onChoose = vi.fn<(machine: DrivenMachine | undefined) => void>();

    const registry = await renderPicker({
      account,
      driven: { id: "mac" as DeviceId, name: "M6-Mac.local" },
      onChoose,
      open: true,
    });
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label^="Device:"]');
    expect(trigger?.textContent).toContain("M6-Mac.local");

    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    await act(async () => items[0]?.click());
    expect(onChoose).toHaveBeenCalledWith(undefined);
    registry.dispose();
  });
});
