import { CodeBlock, Popover } from "as-one";

/** The quickest way in. Its button becomes the command. */
export function Try() {
  return (
    <Popover.Root>
      <Popover.Trigger weight="soft" className="tall">
        Try in your browser
      </Popover.Trigger>
      <Popover.Panel
        title="Try Cerium in your browser"
        description="Run this command in your terminal to open the full app in a browser tab. It runs on your own computer. Requires Node 24.11 or newer, with no account needed."
        actions={<Popover.Close>Done</Popover.Close>}
      >
        <div className="command">
          <CodeBlock code="npx @ceriumhq/host ui" />
        </div>
      </Popover.Panel>
    </Popover.Root>
  );
}
