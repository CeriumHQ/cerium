import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useRef, useState } from "react";

import { folderBrowserAtom } from "../../backend/projects.ts";
import { openProject } from "../../backend/repositories.ts";
import { DialogButton, DialogField, DialogInput, FormDialog } from "../../components/ui/FormDialog.tsx";
import { messageOf } from "../viewer/previews.tsx";
import { FolderBrowser } from "./FolderBrowser.tsx";

/** The destination is always a path on the host executing the RPC. */
export function ProjectDialog({
  kind,
  machine,
  start,
  onClose,
  onSaved,
}: {
  readonly kind: "add" | "clone";
  readonly machine: string | undefined;
  /** Where the folder browser opens: beside the project used last, or home. */
  readonly start?: string | undefined;
  readonly onClose: () => void;
  readonly onSaved: (path: string) => void;
}) {
  const cloning = kind === "clone";
  const [url, setUrl] = useState("");
  const [folder, setFolder] = useState("");
  const [request, setRequest] = useState<ReturnType<typeof openProject>>();
  const [error, setError] = useState<string>();
  const [browsed, setBrowsed] = useState<string>();
  const search = useRef<HTMLInputElement>(null);
  const browsing = useAtomValue(folderBrowserAtom);
  const host = machine ?? "this host";
  const target = browsing ? (browsed ?? "") : folder.trim();
  const valid = target !== "" && (!cloning || url.trim() !== "");
  const submit = () => {
    setError(undefined);
    if (valid) setRequest(openProject(target, cloning ? url.trim() : undefined));
  };

  return (
    <FormDialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={cloning ? "Clone a repository" : "Add a project folder"}
      description={
        cloning
          ? `Git creates a folder named after the repository inside the destination on ${host}.`
          : browsing
            ? `Choose a folder on ${host}. Open a folder to look inside it.`
            : `Enter the full path of an existing folder on ${host}.`
      }
      wide={browsing}
      {...(browsing && !cloning ? { initialFocus: search } : {})}
      onSubmit={() => {
        if (!request) submit();
      }}
      actions={
        <DialogButton type="submit" tone="primary" disabled={!valid || request !== undefined}>
          {cloning ? "Clone here" : "Add folder"}
        </DialogButton>
      }
    >
      {cloning ? (
        <DialogField label="Repository address">
          <DialogInput
            disabled={request !== undefined}
            value={url}
            onChange={(event) => setUrl(event.currentTarget.value)}
            placeholder="https://github.com/owner/repository.git"
          />
        </DialogField>
      ) : null}
      {browsing ? (
        <div className="flex flex-col gap-1.5">
          {cloning ? (
            <span className="text-meta text-fg-secondary max-md:text-[13px]">Destination folder</span>
          ) : null}
          <FolderBrowser
            start={start}
            disabled={request !== undefined}
            searchRef={search}
            onChange={setBrowsed}
          />
        </div>
      ) : (
        <DialogField label={cloning ? "Destination folder" : "Folder path"}>
          <DialogInput
            disabled={request !== undefined}
            value={folder}
            onChange={(event) => setFolder(event.currentTarget.value)}
            placeholder="Absolute folder path"
          />
        </DialogField>
      )}
      {request ? (
        <ProjectResult
          request={request}
          onSaved={onSaved}
          onFailure={(message) => {
            setError(message);
            setRequest(undefined);
          }}
        />
      ) : null}
      {error ? (
        <p role="alert" className="text-meta leading-relaxed text-error-text">
          {error}
        </p>
      ) : null}
    </FormDialog>
  );
}

function ProjectResult({
  request,
  onSaved,
  onFailure,
}: {
  readonly request: ReturnType<typeof openProject>;
  readonly onSaved: (path: string) => void;
  readonly onFailure: (message: string) => void;
}) {
  const result = useAtomValue(request);
  useEffect(() => {
    if (AsyncResult.isFailure(result))
      onFailure(messageOf(result.cause, "Cerium couldn't open that project."));
    else if (AsyncResult.isSuccess(result) && result.value._tag === "Saved") onSaved(result.value.path);
  }, [result, onSaved, onFailure]);
  const event = AsyncResult.isSuccess(result) ? result.value : undefined;
  return (
    <p aria-live="polite" className="truncate text-meta text-fg-tertiary">
      {event?._tag === "Progress" ? event.text : "Opening project…"}
    </p>
  );
}
