import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Button } from "@base-ui/react/button";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { Check, FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";

import { savedProjectsAtom } from "../../../backend/projects.ts";
import { ScrollArea } from "../../../components/ui/ScrollArea.tsx";
import { FolderPickerDialog } from "../../composer/FolderPickerDialog.tsx";
import { folderName } from "../../composer/folderPaths.ts";
import { Eyebrow, Headline, Reveal } from "../parts.tsx";
import type { StepProps } from "../Welcome.tsx";

/**
 * The last step: the project the first thread works in, from those Cerium knows or any folder. The
 * welcome hands the window over on a new thread in it.
 */
export function Project({
  number,
  titleId,
  project,
  onProject,
}: StepProps & {
  readonly project: string | undefined;
  readonly onProject: (folder: string) => void;
}) {
  const saved = AsyncResult.getOrElse(useAtomValue(savedProjectsAtom), () => []);
  const [browsing, setBrowsing] = useState(false);
  const folders = [
    ...new Set([
      ...(project === undefined ? [] : [project]),
      ...saved.filter((each) => each.missing !== true).map((each) => each.path),
    ]),
  ].slice(0, 6);
  // The project used most recently is picked to begin with, so the way on lands somewhere.
  const first = folders[0];
  useEffect(() => {
    if (project === undefined && first !== undefined) onProject(first);
  }, [project, first, onProject]);
  return (
    <div className="grid h-full grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] items-center gap-[clamp(24px,6vw,120px)] px-(--welcome-gutter) pb-[2vh]">
      <div className="flex flex-col items-start">
        <Eyebrow number={number}>Project</Eyebrow>
        <Headline
          id={titleId}
          lines={["Pick a", "project."]}
          className="text-[length:clamp(48px,min(6.6vw,11vh),112px)]"
        />
        <Reveal order={3} className="mt-[clamp(22px,4vh,40px)] max-w-[24rem]">
          <p className="text-reading leading-relaxed text-fg-secondary">
            The folder your first thread works in. Cerium opens on a new thread there, ready for the task.
          </p>
        </Reveal>
      </div>
      <Reveal order={3.5} className="flex min-h-0 flex-col gap-2">
        {folders.length > 0 ? (
          <ScrollArea viewportClassName="max-h-[min(52vh,480px)]">
            <RadioGroup
              value={project ?? ""}
              onValueChange={(value) => {
                if (typeof value === "string" && value !== "") onProject(value);
              }}
              aria-label="Project"
              className="flex flex-col gap-1.5"
            >
              {folders.map((folder) => (
                <Radio.Root
                  key={folder}
                  value={folder}
                  className="group flex items-center gap-3 rounded-xl border border-line-subtle bg-surface-raised px-4 py-3 text-left shadow-raised backdrop-blur-xl transition-colors hover:bg-surface-hover data-checked:border-accent"
                >
                  <FolderOpen size={16} strokeWidth={1.75} className="shrink-0 text-fg-tertiary" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-body font-medium text-fg-primary">
                      {folderName(folder)}
                    </span>
                    <span className="truncate font-mono text-caption text-fg-tertiary">{folder}</span>
                  </span>
                  <Radio.Indicator className="grid size-5 shrink-0 place-items-center rounded-full bg-accent text-accent-fg">
                    <Check size={12} strokeWidth={2.5} />
                  </Radio.Indicator>
                </Radio.Root>
              ))}
            </RadioGroup>
          </ScrollArea>
        ) : null}
        <Button
          onClick={() => setBrowsing(true)}
          className="flex h-11 items-center gap-2 self-start rounded-xl border border-dashed border-line-strong px-4 text-body text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg-primary"
        >
          <FolderOpen size={15} strokeWidth={1.75} />
          {folders.length > 0 ? "Another folder…" : "Choose a folder…"}
        </Button>
      </Reveal>
      <FolderPickerDialog
        open={browsing}
        onOpenChange={setBrowsing}
        current={project}
        title="Choose a project"
        onPick={onProject}
      />
    </div>
  );
}
