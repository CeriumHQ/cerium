import { Accordion, CodeBlock, Tabs } from "as-one";
import type { File, Release } from "./release";
import { powershell, unix } from "./systems";

const chips = { x64: "Intel or AMD", arm64: "ARM" } as const;
const named = { darwin: "Mac", win32: "Windows", linux: "Linux" } as const;
const order = ["darwin", "win32", "linux"];
/** cerium-host-0.25.0-darwin-arm64.tar.gz: Mac, ARM. */
const hostOf = (file: File) => {
  const [, system, chip] = file.name.match(/-(darwin|win32|linux)-(x64|arm64)\./) as unknown as [
    string,
    keyof typeof named,
    keyof typeof chips,
  ];
  return {
    file,
    system,
    name: `${named[system]} (${system === "darwin" ? (chip === "arm64" ? "Apple silicon" : "Intel") : chips[chip]})`,
  };
};

/** For who knows what a terminal is, and for who wants one file in particular. */
export function More({ files, hosts, all }: Release & { all: string }) {
  // The newest one, whatever its number is.
  const apps: [string, File][] = [
    ["Mac (Apple silicon)", { ...files.mac, name: ".dmg" }],
    ["Windows 11", { ...files.windows, name: ".exe" }],
    ["Ubuntu, Mint, and Debian", { ...files.deb, name: ".deb" }],
    ["Fedora and Red Hat", { ...files.rpm, name: ".rpm" }],
    ["Other Linux (AppImage)", { ...files.appimage, name: ".AppImage" }],
  ];
  return (
    <Accordion.Root className="more-all">
      <Accordion.Section title="Install from a terminal">
        <p>
          Run the full Cerium workspace in your browser. This also works on Intel Macs, ARM computers, and
          remote servers.
        </p>
        <Tabs.Root defaultValue="unix">
          <Tabs.List aria-label="Choose your setup">
            <Tabs.Tab value="unix">Mac and Linux</Tabs.Tab>
            <Tabs.Tab value="windows">Windows</Tabs.Tab>
            <Tabs.Tab value="node">With Node</Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="unix">
            <CodeBlock wrap code={`${unix}\ncerium-host ui`} />
          </Tabs.Panel>
          <Tabs.Panel value="windows">
            <CodeBlock wrap code={`${powershell}\ncerium-host ui`} />
          </Tabs.Panel>
          <Tabs.Panel value="node">
            <CodeBlock wrap code="npx @ceriumhq/host ui" />
            <p className="quiet">Requires Node 24.11 or newer.</p>
          </Tabs.Panel>
        </Tabs.Root>
      </Accordion.Section>
      <Accordion.Section title="Keep running on a server">
        <p>
          Install Cerium on a server or spare computer, then connect it to your account so you can reach it
          from your laptop or phone.
        </p>
        <CodeBlock
          wrap
          code={'cerium-host login --name "Home server"\ncerium-host service install\ncerium-host status'}
        />
      </Accordion.Section>
      <Accordion.Section title="All downloads">
        <h4>Desktop app</h4>
        <Files of={apps} />
        {hosts.length > 0 && (
          <>
            <h4>Command line host</h4>
            <Files
              of={hosts
                .map(hostOf)
                .sort((a, b) => order.indexOf(a.system) - order.indexOf(b.system))
                .map(({ name, file }) => [name, file])}
            />
          </>
        )}
        <p>
          Browse <a href={all}>all release files</a> or{" "}
          <a href={all.replace("/latest", "")}>older versions</a> on GitHub.
        </p>
      </Accordion.Section>
    </Accordion.Root>
  );
}

function Files({ of }: { of: [string, File][] }) {
  return (
    <ul className="files">
      {of.map(([name, file]) => (
        <li key={file.name}>
          <a href={file.href}>{name}</a>
          <span className="files-name">{file.name}</span>
          <span className="files-size">{file.size}</span>
        </li>
      ))}
    </ul>
  );
}
