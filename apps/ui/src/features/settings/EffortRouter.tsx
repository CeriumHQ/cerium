import { Button } from "../../components/ui/Button.tsx";
import { usdPrecise } from "../../lib/format.ts";
import { defaultSettings } from "@cerium/protocol";
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { ArrowUpRight, Route, Users } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";

import {
  effortRouterStatusAtom,
  removeEffortRouterKey,
  saveEffortRouterKey,
  settingsAtom,
} from "../../backend/atoms.ts";
import { machineAtom } from "../../backend/machine.ts";
import { WEB } from "../../backend/target.ts";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog.tsx";
import { SelectItem, SelectPopup, SelectRoot, SelectTrigger } from "../../components/ui/Select.tsx";
import { messageOf } from "../terminal/model.ts";
import {
  SettingsCard,
  SettingsList,
  SettingsNote,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "./parts.tsx";
import { keyStorageHint, OPENROUTER_KEYS_URL, routerHint } from "./effortRouterModel.ts";
import { RowButton } from "./ToolRow.tsx";
import { useSetting } from "./useSetting.ts";

const childrenLabel = { router: "Auto", lead: "Lead's level" } as const;

/**
 * The effort router: a decision model, through the user's own OpenRouter key (BYOK), picks the
 * reasoning effort of agents on Auto before each turn. The key is typed only into the desktop app of
 * the computer whose agents use it, and saving one that checks out turns the router on; another
 * device sees that there is one, and can remove it.
 */
export function EffortRouterSettings() {
  const status = useAtomValue(effortRouterStatusAtom);
  const refreshStatus = useAtomRefresh(effortRouterStatusAtom);
  const refreshSettings = useAtomRefresh(settingsAtom);
  const save = useAtomSet(saveEffortRouterKey, { mode: "promise" });
  const remove = useAtomSet(removeEffortRouterKey, { mode: "promise" });
  const machine = useAtomValue(machineAtom);
  const {
    value: router,
    saved,
    save: saveRouter,
    error: routerError,
  } = useSetting("effortRouter", defaultSettings.effortRouter);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [keyError, setKeyError] = useState<string>();
  const [confirmPlainFile, setConfirmPlainFile] = useState(false);

  const monthEndsAt = AsyncResult.isSuccess(status) ? status.value.monthEndsAt : undefined;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(
        () => {
          refreshStatus();
          schedule();
        },
        Math.min(60_000, Math.max(1000, (monthEndsAt ?? Infinity) - Date.now() + 50)),
      );
    };
    schedule();
    return () => clearTimeout(timer);
  }, [refreshStatus, monthEndsAt]);

  // A machine too old for the router has nothing to show.
  if (AsyncResult.isFailure(status)) {
    return (
      <EffortRouterPage>
        <SettingsNote>Update Cerium on that computer to use the effort router.</SettingsNote>
      </EffortRouterPage>
    );
  }
  const known = AsyncResult.isSuccess(status) ? status.value : undefined;
  const key = known?.key;
  const protection = known?.protection;
  const local = !WEB && machine === undefined;
  const storageHint = local ? keyStorageHint({ protection, hasKey: key !== undefined }) : undefined;
  const switchHint = routerHint({
    enabled: router.enabled,
    hasKey: known === undefined ? undefined : key !== undefined,
    local,
    machineName: machine?.name,
  });

  const performSave = () => {
    const trimmed = draft.trim();
    if (trimmed === "" || busy) return;
    setBusy(true);
    setKeyError(undefined);
    save({ payload: { key: trimmed } }).then(
      () => {
        setDraft("");
        setBusy(false);
        refreshStatus();
        // The backend turned the router on with the key.
        refreshSettings();
      },
      (failure: unknown) => {
        setBusy(false);
        setKeyError(messageOf(failure));
      },
    );
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (draft.trim() === "" || busy) return;
    if (protection === "file") {
      setConfirmPlainFile(true);
      return;
    }
    performSave();
  };
  const forget = () => {
    setBusy(true);
    setKeyError(undefined);
    remove({ payload: undefined }).then(
      () => {
        setBusy(false);
        refreshStatus();
        refreshSettings();
      },
      (failure: unknown) => {
        setBusy(false);
        setKeyError(messageOf(failure));
      },
    );
  };

  return (
    <EffortRouterPage>
      <SettingsList>
        <SettingsRow
          label="Pick effort automatically"
          hint={
            switchHint === undefined ? undefined : switchHint.attention ? (
              <span className="text-attention-text">{switchHint.text}</span>
            ) : (
              switchHint.text
            )
          }
          error={routerError}
          control={(labelledBy) => (
            <SettingsSwitch
              checked={router.enabled}
              onCheckedChange={(on) => saveRouter({ ...router, enabled: on })}
              disabled={saved === undefined || (key === undefined && !router.enabled)}
              labelledBy={labelledBy}
            />
          )}
        />
        {router.enabled ? (
          <SettingsRow
            label="Agents a lead starts"
            hint="When the lead names no effort for them"
            className="pr-2.5"
            control={() => (
              <SelectRoot
                value={router.children}
                onValueChange={(next) => next !== null && saveRouter({ ...router, children: next })}
              >
                <SelectTrigger label="Effort of agents a lead starts">
                  {childrenLabel[router.children]}
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="router" icon={Route} description="The router picks their effort too">
                    {childrenLabel.router}
                  </SelectItem>
                  <SelectItem value="lead" icon={Users} description="They run at the lead's current level">
                    {childrenLabel.lead}
                  </SelectItem>
                </SelectPopup>
              </SelectRoot>
            )}
          />
        ) : null}
        <SettingsRow
          label="OpenRouter key"
          hint={
            local ? (
              storageHint === undefined ? undefined : (
                <>
                  <span className={storageHint.attention ? "text-attention-text" : undefined}>
                    {storageHint.text}
                  </span>
                  {key ? null : (
                    <>
                      {" "}
                      <a
                        href={OPENROUTER_KEYS_URL}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-0.5 text-fg-secondary transition-colors hover:text-fg-primary"
                      >
                        Create a key
                        <ArrowUpRight size={11} strokeWidth={2} aria-hidden="true" />
                      </a>
                    </>
                  )}
                </>
              )
            ) : key ? undefined : (
              `Add it in the Cerium app on ${machine?.name ?? "that computer"}.`
            )
          }
          error={keyError}
          control={() =>
            key ? (
              <span className="flex shrink-0 items-center gap-3">
                <span className="font-mono text-meta text-fg-tertiary">•••• {key.last4}</span>
                <RowButton onClick={forget}>Remove</RowButton>
              </span>
            ) : local ? (
              <form onSubmit={submit} className="flex shrink-0 items-center gap-2">
                <input
                  type="password"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  placeholder="sk-or-…"
                  aria-label="OpenRouter key"
                  spellCheck={false}
                  autoComplete="off"
                  disabled={busy || known === undefined}
                  className="h-7 w-44 min-w-0 rounded-md border border-line-strong bg-transparent px-2 text-meta text-fg-primary outline-none placeholder:text-fg-tertiary focus-visible:border-fg-tertiary disabled:opacity-40 max-md:w-32"
                />
                <Button type="submit" tone="primary" size="sm" disabled={busy || draft.trim() === ""}>
                  {busy ? "Checking…" : "Save"}
                </Button>
              </form>
            ) : null
          }
        />
      </SettingsList>
      <SettingsSection title="This month" description="At this month's usage rate. Both reset each month.">
        <SettingsCard>
          <dl className="grid grid-cols-2 gap-4 px-4 py-3.5">
            <div>
              <dt className="text-meta text-fg-tertiary">Spent</dt>
              <dd className="mt-0.5 text-reading tabular-nums text-fg-primary">
                {known ? usdPrecise(known.monthUsd) : "-"}
              </dd>
            </div>
            <div>
              <dt className="text-meta text-fg-tertiary">Estimated by month end</dt>
              <dd className="mt-0.5 text-reading tabular-nums text-fg-primary">
                {known?.projectedMonthUsd === undefined ? "-" : usdPrecise(known.projectedMonthUsd)}
              </dd>
            </div>
          </dl>
        </SettingsCard>
      </SettingsSection>
      <ConfirmDialog
        open={confirmPlainFile}
        onOpenChange={setConfirmPlainFile}
        title="Save key in an unencrypted file?"
        description="This build can't use the OS keychain (unsigned macOS or headless host), so your OpenRouter key will be saved in a user-only file (0600) on this computer rather than encrypted storage. Only continue if you're comfortable keeping it there."
        confirmLabel="Save key"
        onConfirm={performSave}
      />
    </EffortRouterPage>
  );
}

function EffortRouterPage({ children }: { children: ReactNode }) {
  return (
    <SettingsPage
      perMachine
      title="Effort router"
      description="Before each turn of an agent on Auto, a decision model picks its reasoning effort from the thread title, branch, and recent turn text. It runs on your own OpenRouter key and bills your OpenRouter account."
    >
      {children}
    </SettingsPage>
  );
}
