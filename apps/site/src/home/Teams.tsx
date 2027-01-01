import { Button, Checkbox, CheckboxGroup, Panel, Select } from "as-one";
import { useLayoutEffect, useRef, useState } from "react";
import { apps, nameOf, setMine, useMine, type AppId } from "./apps";
import { fly } from "./fly";
import type { Pair } from "./pictures";
import { useWorn } from "./useDark";
import { Logo } from "./Logo";

// Who gets a job until somebody chooses: the first of these that is there. Planning, Design, Copy and Final review
// go where the app's own example team sends them (apps/ui/src/features/settings/Teams.tsx in Cerium).
const roles: { id: string; name: string; does: string; prefer: AppId[] }[] = [
  { id: "plan", name: "Planning", does: "Leads the thread and plans the steps", prefer: ["claude"] },
  { id: "build", name: "Backend", does: "Writes the core code changes", prefer: ["cursor", "claude"] },
  {
    id: "tests",
    name: "Tests",
    does: "Writes and runs the test suite",
    prefer: ["copilot", "opencode", "codex"],
  },
  { id: "design", name: "Design", does: "Handles layout, UI, and polish", prefer: ["claude"] },
  {
    id: "copy",
    name: "Copy and docs",
    does: "Writes interface text and documentation",
    prefer: ["antigravity", "grok", "claude"],
  },
  {
    id: "review",
    name: "Final review",
    does: "Checks the finished work without editing files",
    prefer: ["codex"],
  },
];

export function Teams({ menu }: { menu: Pair }) {
  const { now } = useWorn(menu);
  const [shown, setShown] = useState(false);
  const mine = useMine();
  const [chosen, setChosen] = useState<Record<string, AppId>>({});
  const who = ({ id, prefer }: (typeof roles)[number]) =>
    mine.includes(chosen[id]!) ? chosen[id]! : (prefer.find((app) => mine.includes(app)) ?? mine[0]!);
  const jobs = roles.map(who).join();

  // Tick one, and its mark goes from the list to the jobs it gets. Take it off, and the next one's comes.
  const home = useRef<HTMLDivElement>(null);
  const before = useRef({ mine, jobs });
  const stop = useRef(new Map<number, () => void>());
  useLayoutEffect(() => {
    const was = before.current;
    before.current = { mine, jobs };
    if (was.mine === mine || !home.current) return;
    const old = was.jobs.split(",");
    const now = jobs.split(",");
    // The selects change their own marks a moment later, still before anything is painted.
    requestAnimationFrame(() => {
      for (const [i, app] of now.entries()) {
        if (old[i] === app || !home.current) continue;
        stop.current.get(i)?.();
        const from = home.current.querySelector(`[data-app="${app}"] .logo`);
        const row = home.current.querySelectorAll<HTMLElement>(".team-sheet li")[i];
        const halt = from && row && fly(from, row, home.current);
        if (halt) stop.current.set(i, halt);
      }
    });
  }, [mine, jobs]);
  const used = new Set(roles.map(who));

  return (
    <div className="team" ref={home}>
      <fieldset className="team-have">
        <legend>Which agents do you have?</legend>
        <CheckboxGroup
          aria-label="Which agents do you have?"
          className="team-apps"
          value={[...mine]}
          onValueChange={(next) => next.length > 0 && setMine(next as AppId[])}
        >
          {apps.map(({ id, name }) => (
            <div key={id} className="team-app" data-app={id} data-on={mine.includes(id) || undefined}>
              <Checkbox value={id}>
                <span className="team-app-name">
                  <Logo app={id} size={22} />
                  {name}
                </span>
              </Checkbox>
            </div>
          ))}
        </CheckboxGroup>
      </fieldset>

      <div className="team-sheet">
        <div className="team-head">
          <h3>Ship it</h3>
          <p className="quiet" aria-live="polite">
            {used.size === 1
              ? `Six roles, all handled by ${nameOf([...used][0]!)}`
              : `Six roles across ${used.size} agents`}
          </p>
        </div>
        <ul>
          {roles.map((role) => (
            <li key={role.id}>
              <div>
                <h4>{role.name}</h4>
                <p className="quiet">{role.does}</p>
              </div>
              <Select.Root
                label={`Agent for ${role.name}`}
                value={who(role)}
                onValueChange={(app) => setChosen({ ...chosen, [role.id]: app as AppId })}
              >
                {mine.map((id) => (
                  <Select.Option key={id} value={id} icon={<Logo app={id} size={18} />}>
                    {nameOf(id)}
                  </Select.Option>
                ))}
              </Select.Root>
            </li>
          ))}
        </ul>
        <div className="team-foot">
          <p className="quiet">Set it up once, then pick the whole team in one click.</p>
          <Button weight="soft" onClick={() => setShown(true)}>
            See it in Cerium
          </Button>
        </div>
        <Panel
          modal
          open={shown}
          onOpenChange={setShown}
          className="closer"
          aria-label="Teams in the Cerium model menu"
        >
          <div className="closer-picture">
            <img
              src={now}
              alt="The Cerium model menu showing two saved teams, Ship it and Quick fix. Beside Ship it are its six roles and the model assigned to each."
              style={{ aspectRatio: "1070 / 640" }}
            />
          </div>
          <footer>
            <span className="quiet">Saved teams sit right beside your individual models.</span>
            <Button weight="soft" onClick={() => setShown(false)}>
              Close
            </Button>
          </footer>
        </Panel>
      </div>
    </div>
  );
}
