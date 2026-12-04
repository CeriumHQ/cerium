import type { RemoteUpdates, UpdateStatus } from "@cerium/rpc";

/** What asking to restart into the update did: `working` when agents would stop and it wasn't forced. */
export type InstallResult = "started" | "working" | "unavailable";

export function updateDownload(options: {
  readonly status: () => UpdateStatus;
  readonly set: (status: UpdateStatus) => void;
  readonly manual: () => boolean;
  readonly working: () => boolean;
  readonly openManual: (version: string) => Promise<void>;
  readonly fetch: (version: string) => Promise<void>;
  readonly failed: (error: unknown) => boolean;
  readonly startInstall: () => void;
}) {
  let restart: RemoteUpdates["restart"] = "idle";

  /** Restarts into the downloaded update, unless agents are working and the user hasn't said to stop them. */
  const install = (anyway: boolean): InstallResult => {
    const status = options.status();
    if (status.kind !== "ready") return "unavailable";
    if (!anyway && options.working()) return "working";
    restart = "idle";
    options.set({ kind: "installing", version: status.version });
    options.startInstall();
    return "started";
  };
  const restartIfIdle = () => {
    restart = "idle";
    if (install(false) === "working") {
      restart = "working";
      options.set(options.status());
    }
  };

  /**
   * Downloads the update a check found. One the user started fails visibly; one that started by
   * itself and lost the network goes back to waiting, and the next check starts it again.
   */
  const download = async (origin: "user" | "background" = "user"): Promise<void> => {
    const status = options.status();
    if (status.kind !== "available" && status.kind !== "failed") return;
    const { version } = status;
    if (options.manual()) {
      await options.openManual(version);
      return;
    }
    options.set({ kind: "downloading", version, percent: 0 });
    try {
      await options.fetch(version);
      options.set({ kind: "ready", version });
      if (restart === "requested") restartIfIdle();
    } catch (error) {
      const requested = restart === "requested";
      restart = "idle";
      const lostNetwork = options.failed(error);
      options.set(
        origin === "background" && !requested && lostNetwork
          ? { kind: "available", version }
          : { kind: "failed", version },
      );
    }
  };

  const apply = (version: string) => {
    const status = options.status();
    if (options.manual() || !("version" in status) || status.version !== version) return;
    if (status.kind === "ready") restartIfIdle();
    else if (status.kind === "downloading" || status.kind === "available" || status.kind === "failed") {
      restart = "requested";
      void download("user");
    }
  };

  return { download, install, apply, restart: () => restart };
}
