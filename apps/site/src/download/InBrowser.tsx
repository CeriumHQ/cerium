import { CodeBlock, Dialog } from "as-one";
import { powershell, unix } from "./systems";

/** The way for a computer that there is no app for, for somebody who never opened a terminal. */
export function InBrowser({
  windows,
  linux,
  weight = "soft",
  className,
}: {
  windows?: boolean;
  linux?: boolean;
  weight?: "solid" | "soft";
  className?: string;
}) {
  return (
    <Dialog.Root>
      <Dialog.Trigger weight={weight} {...(className ? { className } : {})}>
        Run in your browser
      </Dialog.Trigger>
      <Dialog.Panel
        title="Run in your browser"
        description="You get the full Cerium workspace, still running locally on your computer. It only takes two commands."
        actions={<Dialog.Close>Done</Dialog.Close>}
      >
        <ol className="steps in-dialog">
          <li>
            <h3>{windows ? "Open PowerShell" : "Open Terminal"}</h3>
            <p className="quiet">
              {windows
                ? "Press the Windows key, type PowerShell, and press Enter."
                : linux
                  ? "Open Terminal from your applications menu."
                  : "Press Command and Space, type Terminal, and press Return."}
            </p>
          </li>
          <li>
            <h3>Paste this command and press {windows || linux ? "Enter" : "Return"}</h3>
            <CodeBlock wrap code={windows ? powershell : unix} />
          </li>
          <li>
            <h3>When it finishes, run this command</h3>
            <CodeBlock wrap code="cerium-host ui" />
            <p className="quiet">
              Cerium opens right in your browser. Next time, this single command is all you need.
            </p>
          </li>
        </ol>
      </Dialog.Panel>
    </Dialog.Root>
  );
}
