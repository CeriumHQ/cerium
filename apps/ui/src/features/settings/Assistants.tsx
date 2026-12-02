import { Button } from "@base-ui/react/button";

import { buttonClass } from "../../components/ui/Button.tsx";
import { defaultSettings, type AccessMode, type ConnectedAssistant } from "@cerium/protocol";
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { Check, Copy } from "lucide-react";
import { useState } from "react";

import { accountAtom, assistantsAtom, disconnectAssistant } from "../../backend/atoms.ts";
import { machineAtom } from "../../backend/machine.ts";
import { WEB } from "../../backend/target.ts";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog.tsx";
import { SelectItem, SelectPopup, SelectRoot, SelectTrigger } from "../../components/ui/Select.tsx";
import { accessLabel } from "../agents/model.ts";
import { copyText } from "../transcript/menus.ts";
import { SettingsList, SettingsNote, SettingsRow, SettingsSection, SettingsSwitch } from "./parts.tsx";
import { RowButton } from "./ToolRow.tsx";
import { useSetting } from "./useSetting.ts";

// Cerium's remote MCP server, which lets any MCP client the user connects to their account (Claude,
// ChatGPT, Grok, an editor, a script) manage their threads: whether the computer the window drives
// takes its requests, and the access the threads it starts get; the server's address; and the apps
// connected, to disconnect.

/** Least access first, as the composer offers them. */
const ACCESS_MODES: ReadonlyArray<AccessMode> = ["readOnly", "ask", "acceptEdits", "auto", "fullAccess"];

/** The first backend that answers assistants (`RPC_VERSION` 43). */
const ASSISTANTS_RPC_VERSION = 43;

const messageOf = (error: unknown) =>
  typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
    ? error.message
    : "Something went wrong. Try again.";

const when = (at: number) =>
  new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

export function ExternalMcpSection({ onOpenAccount }: { onOpenAccount?: () => void }) {
  const result = useAtomValue(accountAtom);
  const account = AsyncResult.isSuccess(result) ? result.value : undefined;
  const machine = useAtomValue(machineAtom);
  const driven =
    machine === undefined || account?._tag !== "SignedIn"
      ? undefined
      : account.devices.find((device) => device.id === machine.id);
  const machineReady =
    account?._tag === "SignedIn" &&
    !(driven !== undefined && (driven.rpcVersion ?? 0) < ASSISTANTS_RPC_VERSION) &&
    !(WEB && machine === undefined);

  return (
    <SettingsSection
      id="external-mcp"
      title="External MCP"
      description="Let external MCP clients — Claude, ChatGPT, Grok, your editor, or scripts — start and manage threads on your computer."
    >
      {account === undefined ? (
        <SettingsNote>Checking…</SettingsNote>
      ) : account._tag !== "SignedIn" ? (
        <SettingsNote>
          External MCP reaches your computers through your Cerium account. Sign in first.{" "}
          {onOpenAccount ? (
            <button
              type="button"
              onClick={onOpenAccount}
              className="text-fg-secondary underline-offset-2 hover:underline"
            >
              Sign in
            </button>
          ) : null}
        </SettingsNote>
      ) : (
        <div className="flex flex-col gap-3">
          {driven !== undefined && (driven.rpcVersion ?? 0) < ASSISTANTS_RPC_VERSION ? (
            <SettingsNote>Update Cerium on {driven.name} to manage its threads over MCP.</SettingsNote>
          ) : WEB && machine === undefined ? (
            <SettingsNote>Connect to a computer to allow external MCP on it.</SettingsNote>
          ) : null}
          <ConnectedBlock showMachineRows={machineReady} machineName={machine?.name} />
        </div>
      )}
    </SettingsSection>
  );
}

/** Whether the driven computer takes assistants' calls, and what access their threads start with. */
function AssistantRows({ machineName }: { machineName?: string | undefined }) {
  const { value, saved, save, error } = useSetting("assistants", defaultSettings.assistants);
  const [confirmEnable, setConfirmEnable] = useState(false);
  return (
    <>
      <SettingsRow
        id="remote-mcp-enabled"
        label={machineName ? `Allow external MCP on ${machineName}` : "Allow external MCP"}
        hint="Connected apps can start threads in your projects and message their agents while Cerium runs here."
        error={error}
        control={(labelledBy) => (
          <SettingsSwitch
            checked={value.enabled}
            onCheckedChange={(on) => {
              if (on) setConfirmEnable(true);
              else save({ ...value, enabled: false });
            }}
            disabled={saved === undefined}
            labelledBy={labelledBy}
          />
        )}
      />
      {value.enabled ? (
        <SettingsRow
          id="remote-mcp-access"
          label="Access"
          hint="What the agents of threads started over MCP may do without asking you."
          inset
          control={() => (
            <SelectRoot
              value={value.access}
              onValueChange={(next) => next !== null && save({ ...value, access: next as AccessMode })}
              disabled={saved === undefined}
            >
              <SelectTrigger label="Access of threads started over MCP">
                {accessLabel[value.access]}
              </SelectTrigger>
              <SelectPopup>
                {ACCESS_MODES.map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {accessLabel[mode]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </SelectRoot>
          )}
        />
      ) : null}
      <ConfirmDialog
        open={confirmEnable}
        onOpenChange={setConfirmEnable}
        title="Allow external MCP on this computer?"
        description="Any MCP app connected to your Cerium account will be able to list saved projects on this computer, start threads at the chosen access level, and message agents in active threads. You remain responsible for actions triggered by connected apps."
        confirmLabel="Allow external MCP"
        onConfirm={() => save({ ...value, enabled: true })}
      />
    </>
  );
}

/** The machine rows + server address in one card, and connected apps below when present. */
function ConnectedBlock({
  showMachineRows,
  machineName,
}: {
  showMachineRows: boolean;
  machineName?: string | undefined;
}) {
  const result = useAtomValue(assistantsAtom);
  const refresh = useAtomRefresh(assistantsAtom);
  const [copied, setCopied] = useState(false);

  const cloudFailed = AsyncResult.isFailure(result);
  const cloudReady = AsyncResult.isSuccess(result);
  const url = cloudReady ? result.value.url : undefined;
  const assistants = cloudReady ? result.value.assistants : [];

  return (
    <>
      {showMachineRows || url !== undefined ? (
        <SettingsList>
          {showMachineRows ? <AssistantRows machineName={machineName} /> : null}
          {url !== undefined ? (
            <SettingsRow
              id="remote-mcp-address"
              label="Server address"
              hint={<code className="block truncate font-mono text-caption text-fg-tertiary">{url}</code>}
              control={() => (
                <Button
                  aria-label="Copy the address"
                  onClick={() => {
                    copyText(url);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }}
                  className={buttonClass({ size: "sm" })}
                >
                  {copied ? <Check size={13} strokeWidth={1.75} /> : <Copy size={13} strokeWidth={1.75} />}
                  {copied ? "Copied" : "Copy"}
                </Button>
              )}
            />
          ) : null}
        </SettingsList>
      ) : null}
      {cloudFailed ? (
        <SettingsNote tone="error">
          Couldn't reach Cerium's cloud for your connected apps.{" "}
          <button type="button" onClick={refresh} className="underline-offset-2 hover:underline">
            Try again
          </button>
        </SettingsNote>
      ) : !cloudReady ? (
        <SettingsNote>Checking connected apps…</SettingsNote>
      ) : assistants.length > 0 ? (
        <SettingsList>
          {assistants.map((assistant) => (
            <AssistantRow key={assistant.id} assistant={assistant} onGone={refresh} />
          ))}
        </SettingsList>
      ) : (
        <p className="px-1 text-meta text-fg-tertiary">No external MCP apps connected to your account yet.</p>
      )}
    </>
  );
}

function AssistantRow({ assistant, onGone }: { assistant: ConnectedAssistant; onGone: () => void }) {
  const disconnect = useAtomSet(disconnectAssistant, { mode: "promise" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <SettingsRow
      label={assistant.name}
      hint={`${assistant.site} · connected ${when(assistant.connectedAt)}${
        assistant.lastUsedAt === undefined ? "" : ` · last used ${when(assistant.lastUsedAt)}`
      }`}
      error={error}
      control={() => (
        <RowButton
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setError(undefined);
            void disconnect({ payload: { id: assistant.id } }).then(
              () => onGone(),
              (failure: unknown) => {
                setBusy(false);
                setError(messageOf(failure));
              },
            );
          }}
        >
          {busy ? "Disconnecting…" : "Disconnect"}
        </RowButton>
      )}
    />
  );
}
