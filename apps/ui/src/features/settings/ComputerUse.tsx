import { defaultComputerUse, type ComputerUseStatus, type ThreadId } from "@cerium/protocol";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useState, type ReactNode } from "react";

import { threadsAtom } from "../../backend/atoms.ts";
import {
  computerUseAtom,
  computerUseOfferedAtom,
  installComputerUse,
  openComputerPermissions,
  stopComputerUse,
} from "../../backend/computerUse.ts";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog.tsx";
import { messageOf } from "../terminal/model.ts";
import { SettingsList, SettingsNote, SettingsRow, SettingsSection, SettingsSwitch } from "./parts.tsx";
import { RowButton } from "./ToolRow.tsx";
import { useSetting } from "./useSetting.ts";

const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);

/**
 * Computer use: agents of every harness see and operate the apps on the driven machine through
 * agent-desktop, which Cerium installs the first time it's turned on. Acting asks first unless an
 * agent runs on Auto or Full access; real pointer and keyboard input is a second switch.
 */
export function ComputerUseSection() {
  const offered = useAtomValue(computerUseOfferedAtom);
  const status = AsyncResult.getOrElse(useAtomValue(computerUseAtom), () => undefined);
  const { value, saved, save, error } = useSetting("computerUse", defaultComputerUse);
  const [confirmEnable, setConfirmEnable] = useState(false);
  const [confirmPhysical, setConfirmPhysical] = useState(false);

  if (!offered) {
    return (
      <ComputerUseWrap>
        <SettingsNote>Update Cerium on that computer to use computer use.</SettingsNote>
      </ComputerUseWrap>
    );
  }
  const unsupported = status?.tool.state === "unsupported";

  return (
    <ComputerUseWrap>
      <SettingsList>
        <SettingsRow
          id="computer-use-enabled"
          label="Let agents use this computer"
          hint={
            unsupported
              ? status.tool.message
              : "They see your apps and act in them, asking first unless they run on Auto or Full access."
          }
          error={error}
          control={(labelledBy) => (
            <SettingsSwitch
              checked={value.enabled}
              onCheckedChange={(enabled) => {
                if (enabled) setConfirmEnable(true);
                else save({ ...value, enabled: false });
              }}
              disabled={saved === undefined || (unsupported && !value.enabled)}
              labelledBy={labelledBy}
            />
          )}
        />
        {value.enabled ? (
          <SettingsRow
            id="computer-use-input"
            label="Mouse and keyboard"
            hint="Also move your pointer and type, which can get in your way. Off, they act through apps' accessibility only."
            control={(labelledBy) => (
              <SettingsSwitch
                checked={value.physicalInput}
                onCheckedChange={(physicalInput) => {
                  if (physicalInput) setConfirmPhysical(true);
                  else save({ ...value, physicalInput: false });
                }}
                disabled={saved === undefined}
                labelledBy={labelledBy}
              />
            )}
          />
        ) : null}
        {value.enabled && status !== undefined && !unsupported && status.tool.state !== "ready" ? (
          <ToolRow status={status} />
        ) : null}
        {value.enabled && status?.permission === "needed" ? <PermissionRow /> : null}
      </SettingsList>
      {status !== undefined && status.sessions.length > 0 ? <InUse status={status} /> : null}
      <ConfirmDialog
        open={confirmEnable}
        onOpenChange={setConfirmEnable}
        title="Let agents use this computer?"
        description="Agents will be able to inspect open windows, capture screenshots, and act in desktop apps (asking first unless running on Auto or Full access). Close sensitive apps before using computer use — you remain responsible for supervising agent actions and following third-party app and service terms."
        confirmLabel="Enable computer use"
        onConfirm={() => save({ ...value, enabled: true })}
      />
      <ConfirmDialog
        open={confirmPhysical}
        onOpenChange={setConfirmPhysical}
        title="Allow real mouse and keyboard input?"
        description="Agents will be able to move your physical pointer and send real keystrokes across your desktop, which can trigger actions in any focused window. Only enable this when you can supervise what agents are doing."
        confirmLabel="Allow physical input"
        onConfirm={() => save({ ...value, physicalInput: true })}
      />
    </ComputerUseWrap>
  );
}

function ComputerUseWrap({ children }: { children: ReactNode }) {
  return (
    <SettingsSection
      id="computer-use"
      title="Computer use"
      description="Agents in any harness can see and operate apps on this computer through system accessibility."
    >
      {children}
    </SettingsSection>
  );
}

/** Setup of the program that does the work, while it runs or when it failed; once ready, nothing. */
function ToolRow({ status }: { readonly status: ComputerUseStatus }) {
  const install = useAtomSet(installComputerUse, { mode: "promise" });
  const [retrying, setRetrying] = useState(false);
  const { state, message } = status.tool;
  const retry = () => {
    setRetrying(true);
    install({ payload: undefined }).then(
      () => setRetrying(false),
      () => setRetrying(false),
    );
  };
  return (
    <SettingsRow
      label={state === "failed" ? "Couldn't set up computer use" : "Setting up…"}
      error={state === "failed" ? message : undefined}
      control={() =>
        state === "failed" ? (
          <RowButton tone="primary" onClick={retry} disabled={retrying}>
            {retrying ? "Setting up…" : "Try again"}
          </RowButton>
        ) : null
      }
    />
  );
}

/** The system's own permission, which the user grants outside Cerium (macOS Accessibility). */
function PermissionRow() {
  const open = useAtomSet(openComputerPermissions, { mode: "promise" });
  const [failed, setFailed] = useState<string>();
  return (
    <SettingsRow
      label={isMac ? "Accessibility permission" : "System permission"}
      hint={
        isMac
          ? "macOS needs it before Cerium can read and use other apps."
          : "Your system needs to allow Cerium to read and use other apps."
      }
      error={failed}
      control={() => (
        <RowButton
          tone="primary"
          onClick={() => {
            setFailed(undefined);
            open({ payload: undefined }).catch((cause: unknown) => setFailed(messageOf(cause)));
          }}
        >
          {isMac ? "Open System Settings" : "Grant"}
        </RowButton>
      )}
    />
  );
}

/** The agents using the computer now, a thread at a time, each with the way to stop it. */
function InUse({ status }: { readonly status: ComputerUseStatus }) {
  const threads = AsyncResult.getOrElse(useAtomValue(threadsAtom), () => []);
  const stop = useAtomSet(stopComputerUse, { mode: "promise" });
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const byThread = Map.groupBy(status.sessions, (session) => session.threadId);
  return (
    <SettingsSection title="In use now">
      <SettingsList>
        {[...byThread].map(([threadId, sessions]) => (
          <SettingsRow
            key={threadId}
            label={threads.find((overview) => overview.thread.id === threadId)?.thread.title ?? "A thread"}
            hint={sessions.map((session) => session.label).join(", ")}
            control={() => (
              <RowButton
                disabled={stopping.has(threadId)}
                onClick={() => {
                  setStopping((current) => new Set(current).add(threadId));
                  stop({ payload: { threadId: threadId as ThreadId } }).catch(() =>
                    setStopping((current) => {
                      const next = new Set(current);
                      next.delete(threadId);
                      return next;
                    }),
                  );
                }}
              >
                Stop
              </RowButton>
            )}
          />
        ))}
      </SettingsList>
    </SettingsSection>
  );
}
