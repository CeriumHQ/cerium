import { Button, Panel, Popover } from "as-one";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { InBrowser } from "./InBrowser";
import { Mark } from "./Mark";
import type { Kind, Release } from "./release";
import { steps, stuck, systems, updates, type System } from "./systems";

const never = () => () => {};
/** Set before the first paint, by mine.js. */
const ofPage = (name: string) =>
  useSyncExternalStore(
    never,
    () => document.documentElement.dataset[name],
    () => undefined,
  );

/** A sheet for each system. Its button downloads the file, and the sheet becomes what to do with it. */
export function Downloads({ files, icon }: { files: Release["files"]; icon: string }) {
  const mine = ofPage("system");
  const sheets = useRef<Partial<Record<System, HTMLElement | null>>>({});
  const [open, setOpen] = useState(false);
  const [got, setGot] = useState<{ system: System; kind: Kind }>({ system: "mac", kind: "mac" });
  const [had, setHad] = useState<Partial<Record<System, Kind>>>({});

  const show = (system: System, kind: Kind) => {
    setGot({ system, kind });
    setHad((before) => ({ ...before, [system]: kind }));
    setOpen(true);
  };
  /** A link to the file, which the browser downloads while the sheet opens. */
  const to = (system: System, kind: Kind) => ({ href: files[kind].href, onClick: () => show(system, kind) });
  const file = files[got.kind];

  // So that the steps are in sight: in one column, the last sheet opens over the first, and further down than all three.
  const all = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    // A frame later, when it is there to be measured.
    const soon = requestAnimationFrame(() => {
      const { top, height } = all.current!.getBoundingClientRect();
      const tall = Math.max(height, all.current!.querySelector(".next")?.scrollHeight ?? 0);
      const up = top - 88;
      const down = top + tall + 24 - innerHeight;
      const by = up < 0 ? up : Math.max(0, Math.min(up, down));
      if (by)
        scrollBy({
          top: by,
          behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        });
    });
    return () => cancelAnimationFrame(soon);
  }, [open]);

  return (
    <div className="sheets" ref={all}>
      {systems.map(({ id, name, needs, yours, file: kind }) => (
        // What casts the shadow stays where it is, so that there is none inside what opens.
        <div key={id} className="place">
          <section
            className="sheet"
            data-system={id}
            aria-labelledby={`for-${id}`}
            ref={(sheet) => void (sheets.current[id] = sheet)}
          >
            <Mark of={id} data-same={`mark-${id}`} />
            <div className="sheet-words">
              <h2 id={`for-${id}`}>{name}</h2>
              <p className="quiet sheet-needs">{needs}</p>
              <p className="quiet sheet-yours">{yours}</p>
            </div>
            <div className="sheet-get">
              <Button
                {...to(id, kind)}
                className="tall"
                weight={mine === id ? "solid" : "soft"}
                aria-label={`Download for ${name}`}
              >
                Download
              </Button>
              {had[id] ? (
                <Button weight="bare" onClick={() => show(id, had[id]!)}>
                  Install steps
                </Button>
              ) : (
                <>
                  <span className="quiet sheet-size">{files[kind].size}</span>
                  <Which system={id} to={(kind) => to(id, kind)} />
                </>
              )}
            </div>
          </section>
        </div>
      ))}

      <Panel
        open={open}
        onOpenChange={setOpen}
        persistent
        from={sheets.current[got.system] ?? null}
        className="next"
      >
        <div className="next-file">
          <Mark of={got.system} data-same={`mark-${got.system}`} />
          <h2>Cerium is downloading</h2>
          <div className="file">
            <img src={icon} alt="" width={44} height={44} />
            <div>
              <p className="file-name">{file.name}</p>
              <p className="quiet">{file.size}</p>
            </div>
          </div>
          <p className="quiet next-again">
            Download did not start? <a href={file.href}>Try again</a>
          </p>
        </div>
        <div className="next-steps">
          <Steps kind={got.kind} help />
          <footer>
            <p className="quiet">{updates[got.kind]}</p>
            <Button weight="soft" onClick={() => setOpen(false)}>
              Close
            </Button>
          </footer>
        </div>
      </Panel>
    </div>
  );
}

/** With `help`, a step where people get stuck can be asked about. That needs JavaScript. */
export function Steps({ kind, help }: { kind: Kind; help?: boolean }) {
  const hard = help ? stuck[kind] : undefined;
  return (
    <ol className="steps">
      {steps[kind].map(({ title, more }, i) => (
        <li key={title}>
          <h3>{title}</h3>
          <p className="quiet">{more}</p>
          {hard?.at === i && (
            <div className="stuck">
              <Popover.Root>
                <Popover.Trigger weight="bare">{hard.asks}</Popover.Trigger>
                <Popover.Panel className="which" title={hard.title} description={hard.text} />
              </Popover.Root>
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}

const others = [
  ["Fedora and Red Hat", "rpm"],
  ["Other Linux (AppImage)", "appimage"],
] as const;

/** For who is not sure that the file is theirs. */
function Which({
  system,
  to,
}: {
  system: System;
  to: (kind: Kind) => { href: string; onClick?: () => void };
}) {
  const [open, setOpen] = useState(false);
  if (system === "linux")
    return (
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger weight="bare">Other Linux</Popover.Trigger>
        <Popover.Panel title="Other Linux" className="which">
          <ul className="others">
            {others.map(([name, kind]) => {
              const { href, onClick } = to(kind);
              const press = () => {
                setOpen(false);
                onClick?.();
              };
              return (
                <li key={kind}>
                  <span>{name}</span>
                  <Button weight="soft" href={href} onClick={press} aria-label={`Download for ${name}`}>
                    Download
                  </Button>
                </li>
              );
            })}
          </ul>
        </Popover.Panel>
      </Popover.Root>
    );
  const mac = system === "mac";
  const asks = "How do I check?";
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger weight="bare">{asks}</Popover.Trigger>
      <Popover.Panel
        className="which"
        title={asks}
        description={
          mac
            ? "Click the Apple icon in the top left corner and choose About This Mac. Next to Chip, look for Apple."
            : "Open Settings, then System, then About. Look for Windows 11, and x64 next to System type."
        }
      >
        <p className="which-else">
          If {mac ? "it says Intel instead" : "yours says something else"}, you can run Cerium in your
          browser.
        </p>
        <InBrowser windows={!mac} />
      </Popover.Panel>
    </Popover.Root>
  );
}
