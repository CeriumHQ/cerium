import { REMOTE_UPDATES_RPC_VERSION, type UpdateCommand } from "@cerium/rpc";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { Effect, Schedule, Stream } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { useState } from "react";

import { accountAtom, drivenRpcVersionAtom } from "../../backend/atoms.ts";
import { Backend, connectionAtom, connectionEpochAtom } from "../../backend/client.ts";
import { machineAtom, type DrivenMachine } from "../../backend/machine.ts";
import { SwitchComputerSheet } from "../account/SwitchComputerSheet.tsx";
import { messageOf } from "../terminal/model.ts";
import { channelLabel, offerVersion, statusText, versionLabel } from "../updates/model.ts";
import { SettingsList, SettingsNote, SettingsPage, SettingsRow, SettingsSection } from "./parts.tsx";
import { RowButton } from "./ToolRow.tsx";

const runUpdate = Backend.mutation("RunDesktopUpdate");
export const remoteUpdatesAtom = Atom.family((deviceId: DrivenMachine["id"]) =>
  Backend.runtime.atom((get) => {
    if (get(machineAtom)?.id !== deviceId || get(drivenRpcVersionAtom) < REMOTE_UPDATES_RPC_VERSION)
      return Stream.empty;
    get(connectionEpochAtom);
    return Stream.unwrap(
      Backend.use((client) => Effect.succeed(client("WatchDesktopUpdates", undefined))),
    ).pipe(Stream.retry(Schedule.spaced("2 seconds")));
  }),
);

/** Remote updates embedded inside General → Updates when driving another computer. */
export function RemoteUpdateSection({ machine }: { machine: DrivenMachine }) {
  const supported = useAtomValue(drivenRpcVersionAtom) >= REMOTE_UPDATES_RPC_VERSION;
  const account = AsyncResult.getOrElse(useAtomValue(accountAtom), () => undefined);
  const [choosing, setChoosing] = useState(false);
  const headless =
    account?._tag === "SignedIn" && account.devices.find((device) => device.id === machine.id)?.headless;
  const canSwitch =
    account?._tag === "SignedIn" &&
    account.devices.some((device) => device.kind === "desktop" && device.id !== machine.id);
  const online = useAtomValue(connectionAtom) === "connected";

  return (
    <SettingsSection
      id="updates"
      title={`Updates · ${machine.name}`}
      action={
        canSwitch ? <RowButton onClick={() => setChoosing(true)}>Switch computer</RowButton> : undefined
      }
    >
      {canSwitch && <SwitchComputerSheet open={choosing} onOpenChange={setChoosing} account={account} />}
      {!online ? (
        <SettingsNote>Waiting for {machine.name} to reconnect…</SettingsNote>
      ) : !supported ? (
        <SettingsNote>Update Cerium on {machine.name} once to enable updates from this device.</SettingsNote>
      ) : (
        <RemoteUpdateRow machine={machine} headless={headless === true} />
      )}
    </SettingsSection>
  );
}

export function RemoteUpdateSettings({ machine }: { machine: DrivenMachine }) {
  const supported = useAtomValue(drivenRpcVersionAtom) >= REMOTE_UPDATES_RPC_VERSION;
  const account = AsyncResult.getOrElse(useAtomValue(accountAtom), () => undefined);
  const [choosing, setChoosing] = useState(false);
  const headless =
    account?._tag === "SignedIn" && account.devices.find((device) => device.id === machine.id)?.headless;
  const canSwitch =
    account?._tag === "SignedIn" &&
    account.devices.some((device) => device.kind === "desktop" && device.id !== machine.id);
  const online = useAtomValue(connectionAtom) === "connected";

  return (
    <SettingsPage
      perMachine
      title="Updates"
      action={
        canSwitch ? <RowButton onClick={() => setChoosing(true)}>Switch computer</RowButton> : undefined
      }
    >
      {canSwitch && <SwitchComputerSheet open={choosing} onOpenChange={setChoosing} account={account} />}
      {!online ? (
        <SettingsNote>Waiting for {machine.name} to reconnect…</SettingsNote>
      ) : !supported ? (
        <SettingsNote>Update Cerium on {machine.name} once to enable updates from this device.</SettingsNote>
      ) : (
        <RemoteUpdateRow machine={machine} headless={headless === true} />
      )}
    </SettingsPage>
  );
}

function RemoteUpdateRow({ machine, headless }: { machine: DrivenMachine; headless: boolean }) {
  const result = useAtomValue(remoteUpdatesAtom(machine.id));
  const send = useAtomSet(runUpdate, { mode: "promise" });
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);
  const run = (command: UpdateCommand) => {
    setSending(true);
    setError(undefined);
    void send({ payload: { deviceId: machine.id, command } })
      .catch((cause: unknown) => setError(messageOf(cause)))
      .finally(() => setSending(false));
  };
  if (!AsyncResult.isSuccess(result)) return <SettingsNote>Reading update status…</SettingsNote>;
  const updates = result.value;
  if (headless && updates?.status.kind === "unsupported")
    return (
      <SettingsNote>
        Run <code>cerium-host update</code> in the terminal on {machine.name}. For npm installs, it prints the
        npm command for your release.
      </SettingsNote>
    );
  if (!updates || updates.status.kind === "unsupported")
    return <SettingsNote>This installation needs to be updated on {machine.name}.</SettingsNote>;
  const { status, restart } = updates;
  const version = offerVersion(status);
  const check = status.kind === "current" || status.kind === "unreachable";
  const apply =
    version !== undefined && !updates.manual && status.kind !== "installing" && restart !== "requested";
  let hint = statusText(updates);
  if (updates.manual && version !== undefined)
    hint = headless
      ? `${versionLabel(version)} is available. Run cerium-host update on ${machine.name} to install it.`
      : `${versionLabel(version)} is available. Install it from the disk image on ${machine.name}.`;
  else if (status.kind === "downloading")
    hint = `Downloading ${versionLabel(status.version)} · ${Math.floor(status.percent)}%${restart === "requested" ? ". Cerium will restart when ready." : ""}`;
  else if (status.kind === "ready" && restart === "working")
    hint = "Agents are working. Tap Update and restart again when they finish.";
  return (
    <SettingsList>
      <SettingsRow
        label={`${versionLabel(updates.version)} · ${channelLabel[updates.buildChannel]}`}
        hint={<output>{hint}</output>}
        error={error}
        control={() =>
          check ? (
            <RowButton disabled={sending} onClick={() => run({ kind: "check" })}>
              Check now
            </RowButton>
          ) : apply && version !== undefined ? (
            <RowButton tone="primary" disabled={sending} onClick={() => run({ kind: "apply", version })}>
              Update and restart
            </RowButton>
          ) : null
        }
      />
    </SettingsList>
  );
}
