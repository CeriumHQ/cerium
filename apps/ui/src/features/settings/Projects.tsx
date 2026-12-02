import type { ProjectInfo } from "@cerium/protocol";
import { HUB_INSTRUCTIONS_RPC_VERSION } from "@cerium/rpc";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { use, useState } from "react";

import { drivenRpcVersionAtom } from "../../backend/atoms.ts";
import { savedProjectsAtom } from "../../backend/projects.ts";
import type { HarnessIndicator } from "../threads/Sidebar.tsx";
import { HubBody, RefreshHub } from "./Hub.tsx";
import { HubInstructions } from "./HubInstructions.tsx";
import { SettingsNote, SettingsPage, SettingsProject, SettingsTabs } from "./parts.tsx";
import { initialProject } from "./scriptsModel.ts";
import { ProjectScriptFields, ProjectSelect } from "./SourceControl.tsx";

export type ProjectsTab = "scripts" | "instructions" | "mcp" | "skills";

const tabs: ReadonlyArray<{ readonly id: ProjectsTab; readonly label: string }> = [
  { id: "scripts", label: "Scripts" },
  { id: "instructions", label: "Instructions" },
  { id: "mcp", label: "MCP servers" },
  { id: "skills", label: "Skills" },
];

const isProjectsTab = (value: string | undefined): value is ProjectsTab =>
  tabs.some((tab) => tab.id === value);

/**
 * Everything scoped to a project under one shared project selector: Scripts (setup, run, teardown,
 * actions), Instructions (canonical file synced across harnesses), MCP servers, and Skills.
 */
export function ProjectsSettings({
  harnesses,
  initialTab,
  tabSeq,
  onOpenHarnesses,
}: {
  harnesses: ReadonlyArray<HarnessIndicator>;
  initialTab?: string | undefined;
  tabSeq?: number | undefined;
  onOpenHarnesses?: () => void;
}) {
  const [state, setState] = useState<{ readonly tab: ProjectsTab; readonly seq: number | undefined }>({
    tab: isProjectsTab(initialTab) ? initialTab : "scripts",
    seq: tabSeq,
  });
  if (state.seq !== tabSeq) {
    setState({ tab: isProjectsTab(initialTab) ? initialTab : state.tab, seq: tabSeq });
  }
  const tab = state.tab;
  const setTab = (next: ProjectsTab) => setState({ tab: next, seq: tabSeq });

  const listed = useAtomValue(savedProjectsAtom);
  const refreshProjects = useAtomRefresh(savedProjectsAtom);
  const rpcVersion = useAtomValue(drivenRpcVersionAtom);
  const from = use(SettingsProject);
  const [picked, setPicked] = useState<string>();
  const projects = AsyncResult.getOrElse(listed, (): ReadonlyArray<ProjectInfo> => []).filter(
    (project) => project.missing !== true,
  );
  const paths = projects.map((project) => project.path);
  const shown = picked !== undefined && paths.includes(picked) ? picked : initialProject(paths, from);
  const instructionsSupported = rpcVersion >= HUB_INSTRUCTIONS_RPC_VERSION;

  return (
    <SettingsPage
      perMachine
      title="Projects"
      description="Scripts, shared instructions, MCP servers, and skills for each project."
      action={
        shown === undefined ? null : <ProjectSelect projects={paths} shown={shown} onPick={setPicked} />
      }
    >
      <SettingsTabs
        tabs={tabs}
        value={tab}
        onChange={setTab}
        label="Project sections"
        trailing={
          shown !== undefined && (tab === "mcp" || tab === "skills") ? (
            <RefreshHub project={shown} />
          ) : undefined
        }
      />

      {shown === undefined ? (
        <SettingsNote>
          No projects yet. Open a folder in a new work thread to configure its scripts, instructions, MCP
          servers, and skills here.
        </SettingsNote>
      ) : tab === "scripts" ? (
        <div data-setting="project-scripts" className="flex flex-col gap-3">
          <p className="text-meta leading-relaxed text-fg-tertiary">
            Setup runs when a worktree is made, Run starts the project, Teardown clears up on archive or
            delete, and actions appear in a thread's Run menu.
          </p>
          <ProjectScriptFields key={shown} project={shown} onSaved={refreshProjects} />
        </div>
      ) : tab === "instructions" ? (
        <div data-setting="project-instructions">
          {instructionsSupported ? (
            <HubInstructions key={shown} project={shown} harnesses={harnesses} />
          ) : (
            <SettingsNote>Update Cerium on this machine to manage project instructions.</SettingsNote>
          )}
        </div>
      ) : (
        <div data-setting={tab === "mcp" ? "mcp-servers" : "skills"} className="flex flex-col gap-7 md:gap-8">
          <HubBody
            key={`${tab}:${shown}`}
            project={shown}
            kind={tab === "mcp" ? "servers" : "skills"}
            harnesses={harnesses}
            {...(onOpenHarnesses ? { onOpen: onOpenHarnesses } : {})}
          />
        </div>
      )}
    </SettingsPage>
  );
}
