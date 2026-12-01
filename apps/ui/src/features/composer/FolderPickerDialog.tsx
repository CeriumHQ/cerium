import { useRef, useState } from "react";

import { DialogButton, FormDialog } from "../../components/ui/FormDialog.tsx";
import { FolderBrowser } from "./FolderBrowser.tsx";
import { folderName, parentOf } from "./folderPaths.ts";

/** Chooses a folder on the driven machine with the folder browser, for a form that holds a folder. */
export function FolderPickerDialog({
  open,
  onOpenChange,
  current,
  title = "Choose a folder",
  onPick,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The folder the form holds now; the browser opens beside it. */
  readonly current?: string | undefined;
  readonly title?: string;
  readonly onPick: (path: string) => void;
}) {
  const [chosen, setChosen] = useState<string>();
  const search = useRef<HTMLInputElement>(null);
  const pick = () => {
    if (chosen === undefined) return;
    onPick(chosen);
    onOpenChange(false);
  };
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      wide
      initialFocus={search}
      onSubmit={pick}
      actions={
        <DialogButton type="submit" tone="primary" disabled={chosen === undefined}>
          <span className="max-w-48 truncate">
            {chosen === undefined ? "Choose" : `Choose ${folderName(chosen)}`}
          </span>
        </DialogButton>
      }
    >
      {open ? (
        <FolderBrowser
          start={current ? parentOf(current) : undefined}
          searchRef={search}
          onChange={setChosen}
        />
      ) : null}
    </FormDialog>
  );
}
