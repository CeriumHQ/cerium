import { Button } from "@base-ui/react/button";

import { buttonClass } from "../../components/ui/Button.tsx";
import { MAX_DEVICE_NAME, type AccountState, type DeviceId, type DeviceInfo } from "@cerium/protocol";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { Ellipsis, ExternalLink, LogIn, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

import {
  accountAtom,
  cancelSignIn,
  deleteAccountData,
  exportAccountData,
  removeDevice,
  renameDevice,
  signIn,
  signOut,
  submitSignInCode,
} from "../../backend/atoms.ts";
import { openSignIn, signInHref } from "../../backend/signIn.ts";
import { WEB } from "../../backend/target.ts";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog.tsx";
import { download } from "../transcript/artifactExport.ts";
import {
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
} from "../../components/ui/Menu.tsx";
import {
  deviceDetails,
  deviceVersion,
  initials,
  orderedDevices,
  presenceLabel,
  reachOf,
  selfNoun,
  thisDevice,
  whyUnreachable,
} from "../account/model.ts";
import { DeviceIcon } from "../account/DeviceIcon.tsx";
import { TitleField } from "../threads/Rename.tsx";
import {
  SettingsCard,
  SettingsList,
  SettingsNote,
  SettingsPage,
  SettingsRow,
  SettingsSection,
} from "./parts.tsx";
import { RowButton } from "./ToolRow.tsx";

const PRIVACY_URL = "https://cerium.nonlooped.xyz/privacy/";
const TERMS_URL = "https://cerium.nonlooped.xyz/terms/";

type SignedIn = Extract<AccountState, { _tag: "SignedIn" }>;

const messageOf = (error: unknown) =>
  typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
    ? error.message
    : "Something went wrong. Try again.";

export function AccountSettings() {
  const result = useAtomValue(accountAtom);
  const account = AsyncResult.isSuccess(result) ? result.value : undefined;
  const live = account?._tag === "SignedIn" && account.connection === "online";

  return (
    <SettingsPage
      title="Account"
      description={
        WEB
          ? "Sign in to the same account here and on your computer to use its agents from this device."
          : account?._tag === "SignedIn"
            ? "Your other devices reach this computer through your Cerium account."
            : "Optional. Signed out, nothing leaves this computer."
      }
    >
      {account === undefined ? (
        <SettingsNote>Checking…</SettingsNote>
      ) : account._tag === "SignedIn" ? (
        <>
          <AccountCard account={account} />
          {thisDevice(account) !== undefined
            ? (() => {
                const devices = orderedDevices(account);
                const computers = devices.filter((device) => device.kind === "desktop");
                const clients = devices.filter((device) => device.kind !== "desktop");
                const list = (items: ReadonlyArray<DeviceInfo>) => (
                  <SettingsCard>
                    <ul className="divide-y divide-line-subtle">
                      {items.map((device) => (
                        <li key={device.id}>
                          <DeviceRow device={device} self={device.id === account.deviceId} live={live} />
                        </li>
                      ))}
                    </ul>
                  </SettingsCard>
                );
                return (
                  <>
                    {computers.length > 0 ? (
                      <SettingsSection
                        id="computers"
                        title="Computers"
                        description={
                          live
                            ? "Run Cerium's backend: agents and threads live here. To add one, sign in on it."
                            : `As this ${selfNoun} last saw them. They update when it's back online.`
                        }
                      >
                        {list(computers)}
                      </SettingsSection>
                    ) : null}
                    {clients.length > 0 ? (
                      <SettingsSection
                        id="devices"
                        title="Clients"
                        description="Browsers and phones that connect to your computers. To add one, sign in to this account on it."
                      >
                        {list(clients)}
                      </SettingsSection>
                    ) : null}
                  </>
                );
              })()
            : null}
          <SyncedDataSection live={live} />
        </>
      ) : (
        <SignInCard account={account} />
      )}
    </SettingsPage>
  );
}

/** Signed out, or waiting on the browser: what signing in does, and the way to start it. */
function SignInCard({ account }: { account: Exclude<AccountState, SignedIn> }) {
  const start = useAtomSet(signIn, { mode: "promise" });
  const cancel = useAtomSet(cancelSignIn, { mode: "promise" });
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string>();

  const begin = () => {
    setStarting(true);
    setError(undefined);
    void start({ payload: undefined }).then(
      ({ url }) => {
        setStarting(false);
        openSignIn(url);
      },
      (failure: unknown) => {
        setStarting(false);
        setError(messageOf(failure));
      },
    );
  };

  const shownError = error ?? (account._tag === "SignedOut" ? account.error : undefined);
  return (
    <SettingsCard className="flex flex-col gap-3 p-4">
      <div className="flex flex-col gap-1">
        <span className="text-reading font-medium text-fg-primary">Connect this {selfNoun}</span>
        <p className="text-meta leading-relaxed text-fg-tertiary">
          Reach it from your phone and your other computers, and get notified there when an agent needs you.
        </p>
      </div>
      {account._tag === "SigningIn" ? (
        <>
          <Progress url={account.url} onCancel={() => void cancel({ payload: undefined })}>
            {WEB
              ? "Finish signing in on Cerium's page."
              : account.handoff === "manual"
                ? "Confirm in your browser, then enter the code it shows."
                : "Finish signing in using your browser."}
          </Progress>
          {account.handoff === "manual" ? <CodeEntry /> : null}
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button onClick={begin} disabled={starting} className={`${buttonClass({ tone: "primary" })} w-fit`}>
            <LogIn size={13} strokeWidth={2} />
            {starting ? "Opening your browser…" : "Sign in"}
          </Button>
          <p className="text-meta text-fg-tertiary">
            Google, GitHub, X or email. Cerium never sees your password. Synced data is not end-to-end
            encrypted — see{" "}
            <a
              href={PRIVACY_URL}
              target="_blank"
              rel="noreferrer"
              className="text-fg-secondary underline-offset-2 hover:underline"
            >
              Privacy
            </a>{" "}
            and{" "}
            <a
              href={TERMS_URL}
              target="_blank"
              rel="noreferrer"
              className="text-fg-secondary underline-offset-2 hover:underline"
            >
              Terms
            </a>
            .
          </p>
          {shownError ? <p className="w-full text-meta text-error-text">{shownError}</p> : null}
        </div>
      )}
    </SettingsCard>
  );
}

/**
 * Where a host that can't be handed the code by the page, as a headless one, takes the code the
 * page shows, which can be opened on any device. A wrong code ends that sign-in.
 */
function CodeEntry() {
  const submit = useAtomSet(submitSignInCode, { mode: "promise" });
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const send = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    void submit({ payload: { input: code.trim() } }).then(
      () => setBusy(false),
      (failure: unknown) => {
        setBusy(false);
        setError(messageOf(failure));
      },
    );
  };
  return (
    <form onSubmit={send} className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <input
          value={code}
          onChange={(event) => setCode(event.target.value)}
          placeholder="Confirmation code"
          aria-label="Confirmation code"
          spellCheck={false}
          autoComplete="one-time-code"
          disabled={busy}
          className="h-8 min-w-0 flex-1 rounded-md border border-line-strong bg-transparent px-2.5 font-mono text-meta text-fg-primary outline-none placeholder:font-sans placeholder:text-fg-tertiary focus-visible:border-fg-tertiary disabled:opacity-40"
        />
        <Button
          type="submit"
          disabled={busy || code.trim() === ""}
          className={`${buttonClass({ tone: "primary" })} shrink-0`}
        >
          {busy ? "Connecting…" : "Connect"}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-meta text-error-text">
          {error}
        </p>
      ) : null}
    </form>
  );
}

/** Waiting on the browser, with the page one click away again. */
function Progress({ url, onCancel, children }: { url: string; onCancel: () => void; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-line-subtle bg-surface-window py-1.5 pr-1.5 pl-3 text-meta">
      <RefreshCw size={13} strokeWidth={1.75} className="shrink-0 animate-spin text-fg-tertiary" />
      <p className="min-w-0 flex-1 text-fg-secondary">{children}</p>
      <a
        href={signInHref(url)}
        {...(WEB ? {} : { target: "_blank", rel: "noreferrer" })}
        className="flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg-primary"
      >
        <ExternalLink size={12} strokeWidth={1.75} />
        Open it again
      </a>
      <QuietButton onClick={onCancel}>Cancel</QuietButton>
    </div>
  );
}

/** What signing this device out does. */
const signOutDescription = WEB
  ? "This device leaves your account and forgets its sign-in. Your computers and their threads aren't touched."
  : "This computer leaves your account: your other devices won't see it or reach it until you sign in again. Its threads stay here.";

const connectionLabel: Record<SignedIn["connection"], string> = {
  online: "Connected",
  connecting: "Connecting…",
  offline: "Can't reach Cerium's cloud",
};

/** Who this computer is signed in as, how it's connected, and signing out. */
function AccountCard({ account }: { account: SignedIn }) {
  const leave = useAtomSet(signOut, { mode: "promise" });
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string>();
  const { name, email, imageUrl } = account.account;

  return (
    <SettingsCard className="flex flex-col">
      <div className="flex items-center gap-3.5 p-4 max-md:flex-wrap max-md:gap-y-2">
        <Avatar name={name} email={email} imageUrl={imageUrl} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-reading font-medium text-fg-primary">
            {name ?? email ?? "Your account"}
          </span>
          {name !== undefined && email !== undefined ? (
            <span className="truncate text-meta text-fg-tertiary">{email}</span>
          ) : null}
        </div>
        {/* A phone has the width for the name, or for these: they go under it. */}
        <div className="flex shrink-0 items-center gap-3 max-md:basis-full max-md:justify-between max-md:pl-12.5">
          <ConnectionState connection={account.connection} />
          <QuietButton onClick={() => setConfirming(true)}>Sign out</QuietButton>
        </div>
      </div>
      {error ? (
        <p className="border-t border-line-subtle px-4 py-3 text-meta text-error-text">{error}</p>
      ) : null}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Sign out of Cerium?"
        description={signOutDescription}
        confirmLabel="Sign out"
        onConfirm={() => {
          setError(undefined);
          void leave({ payload: undefined }).catch((failure: unknown) => setError(messageOf(failure)));
        }}
      />
    </SettingsCard>
  );
}

/** Exporting or permanently erasing every synced record stored on the relay for this account. */
function SyncedDataSection({ live }: { readonly live: boolean }) {
  const runExport = useAtomSet(exportAccountData, { mode: "promise" });
  const runDelete = useAtomSet(deleteAccountData, { mode: "promise" });
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string>();

  const exportData = () => {
    setExporting(true);
    setExportError(undefined);
    void runExport({ payload: undefined }).then(
      (json) => {
        setExporting(false);
        download(new Blob([json], { type: "application/json; charset=utf-8" }), "cerium-account-export.json");
      },
      (failure: unknown) => {
        setExporting(false);
        setExportError(messageOf(failure));
      },
    );
  };

  const deleteData = () => {
    setDeleting(true);
    setDeleteError(undefined);
    void runDelete({ payload: undefined }).then(
      () => {
        setDeleting(false);
      },
      (failure: unknown) => {
        setDeleting(false);
        setDeleteError(messageOf(failure));
      },
    );
  };

  return (
    <SettingsSection
      id="synced-data"
      title="Your synced data"
      description="Synced threads, drafts, tasks, devices, push subscriptions, and connected external MCP apps held by Cerium's relay."
    >
      <SettingsList>
        <SettingsRow
          id="export-data"
          label="Export synced data"
          hint="Downloads a JSON copy of everything stored for your account on the relay."
          error={exportError}
          control={() => (
            <RowButton onClick={exportData} disabled={!live || exporting || deleting}>
              {exporting ? "Exporting…" : "Export JSON"}
            </RowButton>
          )}
        />
        <SettingsRow
          id="delete-data"
          label="Delete synced data"
          hint="Erases all synced relay records and signs out every device. Local SQLite threads on your computers stay untouched."
          error={deleteError}
          control={() => (
            <Button
              onClick={() => setConfirmDelete(true)}
              disabled={!live || deleting || exporting}
              className={buttonClass({ tone: "danger", size: "sm" })}
            >
              {deleting ? "Deleting…" : "Delete…"}
            </Button>
          )}
        />
      </SettingsList>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete all synced relay data?"
        description="This permanently erases your profile, devices, synced threads and events, drafts, tasks, push subscriptions, and connected remote MCP grants from Cerium's relay, and signs out every device. Threads kept locally in SQLite on your computers are not affected."
        confirmLabel="Delete synced data"
        onConfirm={deleteData}
      />
    </SettingsSection>
  );
}

function Avatar({
  name,
  email,
  imageUrl,
}: {
  name: string | undefined;
  email: string | undefined;
  imageUrl: string | undefined;
}) {
  const [broken, setBroken] = useState(false);
  return imageUrl !== undefined && !broken ? (
    <img
      src={imageUrl}
      alt=""
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      className="size-9 shrink-0 rounded-full border border-line-subtle object-cover"
    />
  ) : (
    <span className="grid size-9 shrink-0 place-items-center rounded-full border border-line-subtle bg-surface-raised text-meta font-medium text-fg-secondary">
      {initials(name, email)}
    </span>
  );
}

function ConnectionState({ connection }: { connection: SignedIn["connection"] }) {
  return (
    <span
      className={`flex shrink-0 items-center gap-1.5 text-meta ${
        connection === "offline" ? "text-attention-text" : "text-fg-tertiary"
      }`}
    >
      <span
        className={`size-1.5 rounded-full ${
          connection === "online"
            ? "bg-success"
            : connection === "offline"
              ? "bg-attention"
              : "animate-pulse border border-fg-tertiary"
        }`}
      />
      {connectionLabel[connection]}
    </span>
  );
}

function QuietButton({
  onClick,
  disabled = false,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Button onClick={onClick} disabled={disabled} className={buttonClass({ tone: "quiet", size: "sm" })}>
      {children}
    </Button>
  );
}

/** One device of the account, with what this one may do to it. */
function DeviceRow({ device, self, live }: { device: DeviceInfo; self: boolean; live: boolean }) {
  const rename = useAtomSet(renameDevice, { mode: "promise" });
  const remove = useAtomSet(removeDevice, { mode: "promise" });
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string>();
  const deviceId = device.id as DeviceId;
  // The build number is for telling builds apart when something's wrong: it waits in the menu.
  const version = deviceVersion(device);
  const details = deviceDetails(device);
  // A desktop too old to be driven is online, but no more reachable than an offline one.
  const outdated = device.kind === "desktop" && reachOf(device).kind === "outdated";
  // What the row says after its details: nothing while the device is simply there, a dot instead.
  const note =
    self || !live
      ? undefined
      : outdated
        ? whyUnreachable(device)
        : device.online
          ? undefined
          : presenceLabel(device);

  const run = (action: Promise<unknown>) => {
    setError(undefined);
    void action.catch((failure: unknown) => setError(messageOf(failure)));
  };

  const saveName = (typed: string) => {
    setEditing(false);
    const name = typed.trim().slice(0, MAX_DEVICE_NAME).trim();
    if (name === "" || name === device.name) return;
    run(rename({ payload: { deviceId, name } }));
  };

  return (
    <div className="flex flex-col gap-1.5 py-3 pr-3 pl-4">
      <div className="flex items-center gap-3">
        <DeviceIcon device={device} size={16} strokeWidth={1.75} className="shrink-0 text-fg-tertiary" />
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-w-0 items-center gap-2">
            {editing ? (
              <TitleField
                title={device.name}
                maxLength={MAX_DEVICE_NAME}
                label="Device name"
                onDone={(typed) => (typed === undefined ? setEditing(false) : saveName(typed))}
                className="h-6 flex-1 text-body font-medium"
              />
            ) : (
              <span className="truncate text-body font-medium text-fg-primary" title={device.name}>
                {device.name}
              </span>
            )}
            {live && device.online && !outdated && !editing ? (
              <span className="size-1.5 shrink-0 rounded-full bg-success">
                <span className="sr-only">Online</span>
              </span>
            ) : null}
            {self && !editing ? (
              <span className="shrink-0 rounded-full border border-line-subtle px-1.5 text-caption leading-4 text-fg-tertiary">
                This {selfNoun}
              </span>
            ) : null}
          </div>
          {/* A phone has no room to cut the line short, so it wraps there. */}
          {details === "" && note === undefined ? null : (
            <span className="text-meta text-fg-tertiary max-md:[overflow-wrap:anywhere] md:truncate">
              {details}
              {note === undefined ? null : (
                <>
                  {details === "" ? null : " · "}
                  <span className={outdated ? "text-attention-text" : undefined}>{note}</span>
                </>
              )}
            </span>
          )}
        </div>
        <MenuRoot>
          <MenuTrigger>
            <Button
              aria-label={`More for ${device.name}`}
              className="grid size-7 shrink-0 place-items-center rounded-md text-fg-tertiary transition-colors hover:bg-surface-hover hover:text-fg-secondary data-popup-open:bg-surface-active data-popup-open:text-fg-secondary"
            >
              <Ellipsis size={15} strokeWidth={1.75} />
            </Button>
          </MenuTrigger>
          <MenuPopup>
            {version === undefined ? null : (
              <MenuGroup>
                <MenuGroupLabel>{version}</MenuGroupLabel>
              </MenuGroup>
            )}
            <MenuItem icon={Pencil} onClick={() => setEditing(true)} disabled={!live}>
              Rename…
            </MenuItem>
            <MenuSeparator />
            {/* Signing out works offline too: this computer forgets its sign-in either way. */}
            <MenuItem icon={Trash2} tone="danger" onClick={() => setRemoving(true)} disabled={!live && !self}>
              {self ? "Sign out…" : "Remove…"}
            </MenuItem>
          </MenuPopup>
        </MenuRoot>
      </div>
      {error ? <p className="pl-7 text-meta text-error-text">{error}</p> : null}
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={self ? "Sign out of Cerium?" : `Remove ${device.name}?`}
        description={
          self
            ? signOutDescription
            : `${device.name} signs out and leaves your account. Signing in there again brings it back.`
        }
        confirmLabel={self ? "Sign out" : "Remove"}
        onConfirm={() => run(remove({ payload: { deviceId } }))}
      />
    </div>
  );
}
