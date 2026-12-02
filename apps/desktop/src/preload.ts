import type { PreviewElement, PreviewTheme, PreviewViewport } from "@cerium/browser/inspector";
import type { NotificationKind } from "@cerium/protocol";
import { contextBridge, ipcRenderer, webUtils } from "electron";

// Sandboxed preload: the UI talks to the backend over its own RPC connection, so the bridge only
// tells the page it is running inside Cerium's shell and where the shell's backend listens, or why
// it stopped (with a restart and the logs folder), offers
// the native dialogs it can't open, and passes on the theme the system should draw the window's glass
// and caption buttons in, and the scale it is drawn at. It hands the page the desktop's accent and
// wallpaper colours for the Desktop theme. The page says when its launch screen has painted, which shows the window. It also tells the page where a pasted file lives and shows a file in
// the file manager, opens it in its own app or in an editor at a line, none of which a page can do itself. Right-clicks no page menu claimed come
// through here for the page's text menu, whose commands the shell runs. The page supplies its
// session state and notification preferences so the shell can use them while the window hibernates.
// Start at login, keeping the computer awake, and updates also go through the shell, which says
// whether the user is at Cerium (focused and active) for the account's presence.
// The main window opens a thread in a window of its own, and hears what the `cerium` command and links ask
// for; the command is installed from Settings.
// Dictation opens Windows' or macOS's microphone privacy settings when they block it. The Preview
// pane's pages are the shell's; the page says where its pane is.
contextBridge.exposeInMainWorld("cerium", {
  shell: "electron",
  platform: process.platform,
  backendConnection: (): Promise<{ url: string; token: string } | undefined> =>
    ipcRenderer.invoke("cerium:backend-connection"),
  backendFailure: (): Promise<unknown> => ipcRenderer.invoke("cerium:backend-failure"),
  onBackendFailure: (listener: (failure: unknown) => void): (() => void) => {
    const forward = (_event: unknown, failure: unknown) => listener(failure);
    ipcRenderer.on("cerium:backend-failure", forward);
    return () => ipcRenderer.off("cerium:backend-failure", forward);
  },
  restartBackend: (): Promise<void> => ipcRenderer.invoke("cerium:restart-backend"),
  startHostService: (): Promise<void> => ipcRenderer.invoke("cerium:start-host-service"),
  updateHost: (): Promise<void> => ipcRenderer.invoke("cerium:update-host"),
  useLocalBackend: (): Promise<void> => ipcRenderer.invoke("cerium:use-local-backend"),
  crashReports: (): Promise<unknown> => ipcRenderer.invoke("cerium:crash-reports"),
  setCrashReports: (enabled: boolean): Promise<unknown> =>
    ipcRenderer.invoke("cerium:set-crash-reports", enabled),
  reportCrash: (report: unknown): void => ipcRenderer.send("cerium:report-crash", report),
  openLogs: (): Promise<void> => ipcRenderer.invoke("cerium:open-logs"),
  openChromiumNotices: (): Promise<void> => ipcRenderer.invoke("cerium:open-chromium-notices"),
  openThirdPartyNotices: (): Promise<void> => ipcRenderer.invoke("cerium:open-third-party-notices"),
  // Empty for a file that only exists in memory, such as a pasted screenshot.
  pathForFile: (file: File): string | undefined => webUtils.getPathForFile(file) || undefined,
  revealPath: (path: string): Promise<void> => ipcRenderer.invoke("cerium:reveal-path", path),
  openPath: (path: string): Promise<void> => ipcRenderer.invoke("cerium:open-path", path),
  cli: (): Promise<unknown> => ipcRenderer.invoke("cerium:cli"),
  installCli: (): Promise<unknown> => ipcRenderer.invoke("cerium:install-cli"),
  removeCli: (): Promise<unknown> => ipcRenderer.invoke("cerium:remove-cli"),
  // Calls back with what the `cerium` command or a `cerium://` link asked for, including what asked
  // before the page listened; listening is what tells the shell to hand those over.
  onLaunch: (listener: (request: unknown) => void): (() => void) => {
    const forward = (_event: unknown, request: unknown) => listener(request);
    ipcRenderer.on("cerium:launch", forward);
    ipcRenderer.send("cerium:launch-ready");
    return () => ipcRenderer.off("cerium:launch", forward);
  },
  editors: (fresh?: boolean): Promise<unknown> => ipcRenderer.invoke("cerium:editors", fresh),
  openInEditor: (id: string, file: string, line?: number, folder?: string): Promise<boolean> =>
    ipcRenderer.invoke("cerium:open-in-editor", id, file, line, folder),
  saveImage: (source: string, name: string): Promise<boolean> =>
    ipcRenderer.invoke("cerium:save-image", source, name),
  saveText: (text: string, name: string, format: "markdown" | "text"): Promise<boolean> =>
    ipcRenderer.invoke("cerium:save-text", text, name, format),
  openHtml: (html: string, name: string): Promise<void> => ipcRenderer.invoke("cerium:open-html", html, name),
  setTheme: (theme: "system" | "dark" | "light"): Promise<boolean> =>
    ipcRenderer.invoke("cerium:set-theme", theme),
  onDarkColorsChange: (listener: (dark: boolean) => void): (() => void) => {
    const forward = (_event: unknown, dark: unknown) => listener(dark === true);
    ipcRenderer.on("cerium:dark-colors", forward);
    return () => ipcRenderer.off("cerium:dark-colors", forward);
  },
  desktopColors: (): Promise<unknown> => ipcRenderer.invoke("cerium:desktop-colors"),
  onDesktopColorsChange: (listener: (colors: unknown) => void): (() => void) => {
    const forward = (_event: unknown, colors: unknown) => listener(colors);
    ipcRenderer.on("cerium:desktop-colors", forward);
    return () => ipcRenderer.off("cerium:desktop-colors", forward);
  },
  setZoom: (factor: number): void => ipcRenderer.send("cerium:set-zoom", factor),
  windowReady: (): void => ipcRenderer.send("cerium:window-ready"),
  onTextMenu: (listener: (request: unknown) => void): (() => void) => {
    const forward = (_event: unknown, request: unknown) => listener(request);
    ipcRenderer.on("cerium:text-menu", forward);
    return () => ipcRenderer.off("cerium:text-menu", forward);
  },
  runTextCommand: (command: unknown): Promise<void> => ipcRenderer.invoke("cerium:text-command", command),
  tabState: (key: string): string | undefined => ipcRenderer.sendSync("cerium:tab-state", key) ?? undefined,
  rememberTabState: (key: string, value: string): void =>
    ipcRenderer.send("cerium:remember-tab-state", key, value),
  setRendererBusy: (busy: boolean): void => ipcRenderer.send("cerium:renderer-busy", busy),
  startAtLogin: (): Promise<{ available: boolean; enabled: boolean }> =>
    ipcRenderer.invoke("cerium:start-at-login"),
  setStartAtLogin: (enabled: boolean): Promise<{ available: boolean; enabled: boolean }> =>
    ipcRenderer.invoke("cerium:set-start-at-login", enabled),
  keepAwake: (): Promise<unknown> => ipcRenderer.invoke("cerium:keep-awake"),
  setKeepAwake: (mode: string): Promise<unknown> => ipcRenderer.invoke("cerium:set-keep-awake", mode),
  onKeepAwakeChange: (listener: (mode: unknown) => void): (() => void) => {
    const forward = (_event: unknown, mode: unknown) => listener(mode);
    ipcRenderer.on("cerium:keep-awake", forward);
    return () => ipcRenderer.off("cerium:keep-awake", forward);
  },
  // Calls back with whether the user is at Cerium now, then on every change.
  onAttendedChange: (listener: (attended: boolean) => void): (() => void) => {
    const forward = (_event: unknown, attended: unknown) => listener(attended !== false);
    ipcRenderer.on("cerium:attended", forward);
    void ipcRenderer.invoke("cerium:attended").then((attended: unknown) => listener(attended !== false));
    return () => ipcRenderer.off("cerium:attended", forward);
  },
  updates: (): Promise<unknown> => ipcRenderer.invoke("cerium:updates"),
  checkForUpdates: (): Promise<unknown> => ipcRenderer.invoke("cerium:check-for-updates"),
  setUpdateChannel: (channel: "stable" | "nightly"): Promise<unknown> =>
    ipcRenderer.invoke("cerium:set-update-channel", channel),
  setAutoDownload: (on: boolean): Promise<unknown> => ipcRenderer.invoke("cerium:set-auto-download", on),
  downloadUpdate: (): Promise<void> => ipcRenderer.invoke("cerium:download-update"),
  installUpdate: (anyway?: boolean): Promise<unknown> => ipcRenderer.invoke("cerium:install-update", anyway),
  onUpdatesChange: (listener: (updates: unknown) => void): (() => void) => {
    const forward = (_event: unknown, updates: unknown) => listener(updates);
    ipcRenderer.on("cerium:updates", forward);
    return () => ipcRenderer.off("cerium:updates", forward);
  },
  notificationPreferences: (preferences: {
    kinds: ReadonlyArray<NotificationKind>;
    silent: boolean;
    badge: boolean;
  }): void => ipcRenderer.send("cerium:notification-preferences", preferences),
  notificationViewing: (threadId: string | undefined): void =>
    ipcRenderer.send("cerium:notification-viewing", threadId),
  testNotification: (silent: boolean): void => ipcRenderer.send("cerium:test-notification", silent),
  notificationBadgeIcons: (icons: ReadonlyArray<string>): void =>
    ipcRenderer.send("cerium:notification-badge-icons", icons),
  openThreadWindow: (threadId: string, mode: "work" | "chat"): void =>
    ipcRenderer.send("cerium:open-thread-window", threadId, mode),
  onFullScreenChange: (listener: (fullScreen: boolean) => void): (() => void) => {
    const forward = (_event: unknown, fullScreen: unknown) => listener(fullScreen === true);
    ipcRenderer.on("cerium:full-screen", forward);
    return () => ipcRenderer.off("cerium:full-screen", forward);
  },
  // The Preview pane's pages, which the shell lays over the window where the pane says.
  preview: {
    setPicking: (threadId: string, enabled: boolean) =>
      ipcRenderer.invoke("cerium:preview-inspector", threadId, "picking", enabled),
    setViewport: (threadId: string, viewport: PreviewViewport) =>
      ipcRenderer.invoke("cerium:preview-inspector", threadId, "viewport", viewport),
    setTheme: (threadId: string, theme: PreviewTheme) =>
      ipcRenderer.invoke("cerium:preview-inspector", threadId, "theme", theme),
    issues: (threadId: string) => ipcRenderer.invoke("cerium:preview-inspector", threadId, "issues"),
    acknowledge: (threadId: string, lastId: number) =>
      ipcRenderer.invoke("cerium:preview-inspector", threadId, "acknowledge", lastId),
    onPicked: (listener: (threadId: string, element: PreviewElement, png: string) => void) => {
      const forward = (_event: unknown, threadId: string, element: PreviewElement, png: string) =>
        listener(threadId, element, png);
      ipcRenderer.on("cerium:preview-picked", forward);
      return () => ipcRenderer.off("cerium:preview-picked", forward);
    },
    place: (threadId: string, bounds: { x: number; y: number; width: number; height: number } | null): void =>
      ipcRenderer.send("cerium:preview-place", threadId, bounds),
    navigate: (threadId: string, input: string): Promise<boolean> =>
      ipcRenderer.invoke("cerium:preview-navigate", threadId, input),
    go: (threadId: string, go: "back" | "forward" | "reload" | "stop"): void =>
      ipcRenderer.send("cerium:preview-go", threadId, go),
    close: (threadId: string): void => ipcRenderer.send("cerium:preview-close", threadId),
    retire: (threadId: string): void => ipcRenderer.send("cerium:preview-retire", threadId),
    still: (threadId: string): Promise<string | undefined> =>
      ipcRenderer.invoke("cerium:preview-still", threadId),
    states: (): Promise<unknown> => ipcRenderer.invoke("cerium:preview-states"),
    onState: (listener: (state: unknown) => void): (() => void) => {
      const forward = (_event: unknown, state: unknown) => listener(state);
      ipcRenderer.on("cerium:preview-state", forward);
      return () => ipcRenderer.off("cerium:preview-state", forward);
    },
    onClosed: (listener: (threadId: string) => void): (() => void) => {
      const forward = (_event: unknown, threadId: unknown) => {
        if (typeof threadId === "string") listener(threadId);
      };
      ipcRenderer.on("cerium:preview-closed", forward);
      return () => ipcRenderer.off("cerium:preview-closed", forward);
    },
  },
  microphoneAccess: (): Promise<string> => ipcRenderer.invoke("cerium:microphone-access"),
  // Only macOS asks for the microphone with a prompt of its own, before dictation first opens it.
  ...(process.platform === "darwin"
    ? {
        requestMicrophoneAccess: (): Promise<string> =>
          ipcRenderer.invoke("cerium:request-microphone-access"),
      }
    : {}),
  // Linux has no microphone privacy page to open.
  ...(process.platform === "win32" || process.platform === "darwin"
    ? {
        openMicrophoneSettings: (): Promise<void> => ipcRenderer.invoke("cerium:open-microphone-settings"),
      }
    : {}),
});
