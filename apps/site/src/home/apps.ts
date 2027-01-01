import { useSyncExternalStore } from "react";

/** The nine coding agents Cerium runs, and how each is signed in to (packages/adapters in Cerium). */
export const apps = [
  { id: "claude", name: "Claude Code", login: "claude auth login" },
  { id: "codex", name: "Codex", login: "codex login" },
  { id: "cursor", name: "Cursor" },
  { id: "copilot", name: "GitHub Copilot", login: "copilot login" },
  { id: "opencode", name: "OpenCode", login: "opencode auth login" },
  { id: "antigravity", name: "Antigravity", login: "agy acp --login" },
  { id: "grok", name: "Grok Build", login: "grok login" },
  { id: "muse", name: "Muse Code", login: "muse login" },
  { id: "devin", name: "Devin", login: "devin auth login" },
] as const satisfies readonly { id: string; name: string; login?: string }[];
export type AppId = (typeof apps)[number]["id"];
export const nameOf = (id: AppId) => apps.find((app) => app.id === id)!.name;

// What a visitor ticks is asked for once, and known where the app is got as well.
let mine: readonly AppId[] = ["claude", "codex", "cursor"];
const first = mine;
const heard = new Set<() => void>();
export function setMine(next: readonly AppId[]) {
  mine = apps.map(({ id }) => id).filter((id) => next.includes(id));
  for (const tell of heard) tell();
}
const listen = (tell: () => void) => {
  heard.add(tell);
  return () => void heard.delete(tell);
};
export const useMine = () =>
  useSyncExternalStore(
    listen,
    () => mine,
    () => first,
  );
