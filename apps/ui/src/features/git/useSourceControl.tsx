import type { ThreadId } from "@cerium/protocol";
import { lazy, Suspense, type ReactNode } from "react";

import type { AskAgentFix } from "../composer/agentFix.ts";
import type { MessageBox } from "../composer/messageBox.ts";
import type { OpenFile } from "../files/model.ts";
import type { OpenCommitFile } from "./SourceControlContent.tsx";

const SourceControlContent = lazy(() =>
  import("./SourceControlContent.tsx").then((m) => ({ default: m.SourceControlContent })),
);

/**
 * Source control for the repository a thread's folder `root` is in, while it is open, kept current:
 * the machine says what changes in the repository, git's own folder included, so what's on screen
 * follows the agents' edits, staging and commits as well as the user's.
 */
export function useSourceControl({
  root,
  open,
  openIn,
  openCommitFile,
  activeFile,
  review,
  onAskFix,
  onClose,
}: {
  /** The thread's folder; none where there is no repository to show. */
  root: string | undefined;
  /**
   * The thread whose agents made the changes, which Commit's review reports to, and its message box,
   * which takes the findings sent to them; none for a thread not started yet.
   */
  review?: { readonly threadId: ThreadId; readonly messageBox: MessageBox | undefined } | undefined;
  onAskFix: AskAgentFix | undefined;
  /** The panel is shown. */
  open: boolean;
  /** Opens a file of the folder `top` in the viewer; absent where the machine can't serve one. */
  openIn: ((top: string) => OpenFile) | undefined;
  /** Opens the files of commits in the viewer, the History tab's, for the folder it's given. */
  openCommitFile: OpenCommitFile;
  /** The file the viewer shows, by the folder it's in. */
  activeFile: { readonly root: string; readonly path: string } | undefined;
  onClose: () => void;
}): ReactNode | undefined {
  const active = root !== undefined && open;
  return active ? (
    <Suspense fallback={null}>
      <SourceControlContent
        root={root}
        openIn={openIn}
        openCommitFile={openCommitFile}
        activeFile={activeFile}
        review={review}
        onAskFix={onAskFix}
        onClose={onClose}
      />
    </Suspense>
  ) : undefined;
}
