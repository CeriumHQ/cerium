// node apps/ui/scripts/animation-probe.ts <scenario> [--port=28620] [--cpu=4] [--runs=3] [--trace] [--visible]
// Drives the transcript's motion and reports frame gaps plus a trace summary. Scenarios: send-prompt,
// expand-work, expand-large-work, scroll-work, control, all. Headless Chrome throttles rAF even on the
// control page, so compare frame gaps only between --visible runs; the trace is meaningful either way.

import { findBrowser, launchBrowser, pickPage } from "../../../packages/browser/src/browser.ts";
import { Page, parseKeys } from "../../../packages/browser/src/page.ts";

interface ProbeSummary {
  readonly label: string;
  readonly elapsedMs: number;
  readonly frames: number;
  readonly fps: number;
  readonly worstGapMs: number;
  readonly p95GapMs: number;
  readonly gapsOver33ms: number;
  readonly gapsOver50ms: number;
  readonly longTasks: number;
  readonly longTaskMs: number;
}

interface TraceSummary {
  readonly totalByEvent: ReadonlyArray<readonly [string, number]>;
  readonly functions: ReadonlyArray<readonly [string, number]>;
  readonly longestTasks: ReadonlyArray<{ readonly name: string; readonly ms: number }>;
}

const args = process.argv.slice(2).filter((arg) => arg !== "--");
const scenario = args.find((arg) => !arg.startsWith("--")) ?? "all";
const option = (name: string) =>
  args
    .find((arg) => arg.startsWith(`--${name}=`))
    ?.split("=")
    .at(1);
const port = Number(option("port") ?? process.env["CERIUM_PORT"] ?? 5173);
const cpu = Number(option("cpu") ?? 4);
const runs = Math.max(1, Number(option("runs") ?? 3));
const trace = args.includes("--trace");
const base = `http://localhost:${port}`;

const INSTALL_PROBE = String.raw`(() => {
  window.__animationProbe?.stop?.();
  const state = {
    stopped: false,
    started: performance.now(),
    frames: 0,
    gaps: [],
    tasks: [],
    raf: 0,
    observer: undefined,
  };
  try {
    state.observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) state.tasks.push({ duration: entry.duration, name: entry.name });
    });
    state.observer.observe({ type: "longtask", buffered: false });
  } catch {}
  let last;
  const tick = (now) => {
    if (state.stopped) return;
    if (last !== undefined) state.gaps.push(now - last);
    last = now;
    state.frames++;
    state.raf = requestAnimationFrame(tick);
  };
  state.raf = requestAnimationFrame(tick);
  state.stop = () => {
    if (state.stopped) return window.__animationProbeResult;
    state.stopped = true;
    cancelAnimationFrame(state.raf);
    state.observer?.disconnect();
    const elapsed = performance.now() - state.started;
    const gaps = state.gaps.slice().sort((a, b) => a - b);
    const pick = (fraction) => gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * fraction))] ?? 0;
    window.__animationProbeResult = {
      elapsedMs: elapsed,
      frames: state.frames,
      fps: state.frames / Math.max(0.001, elapsed / 1000),
      worstGapMs: gaps.at(-1) ?? 0,
      p95GapMs: pick(0.95),
      gapsOver33ms: state.gaps.filter((gap) => gap > 33.4).length,
      gapsOver50ms: state.gaps.filter((gap) => gap > 50).length,
      longTasks: state.tasks.length,
      longTaskMs: state.tasks.reduce((total, task) => total + task.duration, 0),
    };
    return window.__animationProbeResult;
  };
  window.__animationProbe = state;
  return true;
})()`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const startProbe = async (page: Page) => {
  await page.evaluate(INSTALL_PROBE);
};

const finishProbe = async (page: Page, label: string, ms: number): Promise<ProbeSummary> => {
  await sleep(ms);
  const result = await page.evaluate<Omit<ProbeSummary, "label">>(`window.__animationProbe?.stop?.()`);
  return { label, ...result };
};

const startTrace = async (page: Page) => {
  const chunks: Array<any> = [];
  const off = page.cdp.on("Tracing.dataCollected", (event) => chunks.push(...(event.value ?? [])));
  await page.cdp.send("Tracing.start", {
    categories: "disabled-by-default-devtools.timeline,devtools.timeline",
    transferMode: "ReportEvents",
  });
  return async () => {
    const complete = page.cdp.once("Tracing.tracingComplete", 10_000);
    await page.cdp.send("Tracing.end");
    await complete;
    off();
    const totals = new Map<string, number>();
    const functions = new Map<string, number>();
    const tasks: Array<{ name: string; ms: number }> = [];
    for (const event of chunks) {
      if (event.ph !== "X" || typeof event.dur !== "number") continue;
      const ms = event.dur / 1000;
      totals.set(event.name, (totals.get(event.name) ?? 0) + ms);
      if (event.name === "RunTask") tasks.push({ name: event.name, ms });
      if (event.name === "FunctionCall" || event.name === "EvaluateScript") {
        const data = event.args?.data ?? {};
        const file = typeof data.url === "string" ? data.url.split("/").at(-1)?.split("?")[0] : "";
        const where = data.lineNumber === undefined ? file : `${file}:${data.lineNumber + 1}`;
        const label = `${data.functionName || "(anonymous)"} ${where}`.trim();
        functions.set(label, (functions.get(label) ?? 0) + ms);
      }
    }
    const totalByEvent = [...totals.entries()]
      .filter(([name]) =>
        [
          "RunTask",
          "EvaluateScript",
          "FunctionCall",
          "UpdateLayoutTree",
          "Layout",
          "Paint",
          "CompositeLayers",
          "UpdateLayerTree",
          "RasterTask",
        ].includes(name),
      )
      .sort((a, b) => b[1] - a[1])
      .map(([name, ms]) => [name, Math.round(ms * 100) / 100] as const);
    return {
      totalByEvent,
      functions: [...functions.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([name, ms]) => [name, Math.round(ms * 100) / 100] as const),
      longestTasks: tasks
        .sort((a, b) => b.ms - a.ms)
        .slice(0, 5)
        .map((task) => ({ ...task, ms: Math.round(task.ms * 100) / 100 })),
    } satisfies TraceSummary;
  };
};

const measure = async (
  page: Page,
  label: string,
  ms: number,
  action: () => Promise<void>,
): Promise<{ probe: ProbeSummary; trace?: TraceSummary }> => {
  const endTrace = trace ? await startTrace(page) : undefined;
  await startProbe(page);
  await action();
  const probe = await finishProbe(page, label, ms);
  return { probe, ...(endTrace ? { trace: await endTrace() } : {}) };
};

const clickLastWork = async (page: Page) => {
  await page.evaluate(`(() => {
    const rows = [...document.querySelectorAll('[data-history-id^="work:"]')];
    const button = rows.at(-1)?.querySelector('button');
    if (!(button instanceof HTMLElement)) throw new Error('No working-section trigger found.');
    button.click();
  })()`);
};

const clickFirstWork = async (page: Page) => {
  await page.evaluate(`(() => {
    const row = document.querySelector('[data-history-id^="work:"]');
    const button = row?.querySelector('button');
    if (!(button instanceof HTMLElement)) throw new Error('No first working-section trigger found.');
    button.scrollIntoView({ block: 'center', behavior: 'instant' });
    button.click();
  })()`);
};

const wheel = async (page: Page, rounds = 12) => {
  if (args.includes("--native-wheel")) {
    const point = { x: 640, y: 400 };
    for (let round = 0; round < rounds; round++) {
      const up = round % 4 < 2;
      await page.cdp.send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        ...point,
        deltaX: 0,
        deltaY: up ? -420 : 420,
      });
      await sleep(70);
    }
    return;
  }
  await page.evaluate(`new Promise((resolve) => {
    const viewport = [...document.querySelectorAll('*')]
      .filter((element) => element instanceof HTMLElement && element.scrollHeight > element.clientHeight + 1000)
      .sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
    if (!(viewport instanceof HTMLElement)) throw new Error('No scrollable transcript found.');
    let round = 0;
    const step = () => {
      const up = round % 4 < 2;
      viewport.scrollTop += up ? -420 : 420;
      round++;
      if (round < ${rounds}) setTimeout(step, 70);
      else resolve(undefined);
    };
    step();
  })`);
};

const sendPrompt = async (page: Page, index: number) => {
  await page.navigate(`${base}/?playground&turn-start`);
  await page.click({ text: "Message" }, { button: "left", count: 1 });
  await page.type("Investigate the flake and fix it.", undefined, true);
  return measure(page, `send-prompt:${index}`, 1_150, async () => page.press(parseKeys("Enter")));
};

const expandWork = async (page: Page, index: number) => {
  await page.navigate(`${base}/?playground&working`);
  await sleep(500);
  // Close the live section without measuring, then measure reopening it.
  await clickLastWork(page);
  await sleep(350);
  return measure(page, `expand-work:${index}`, 650, () => clickLastWork(page));
};

const expandLargeWork = async (page: Page, index: number) => {
  await page.navigate(`${base}/?playground&working`);
  await sleep(500);
  return measure(page, `expand-large-work:${index}`, 800, () => clickFirstWork(page));
};

const scrollWork = async (page: Page, index: number) => {
  await page.navigate(`${base}/?playground&working&history=500`);
  await sleep(700);
  const open = await measure(page, `scroll-work-open:${index}`, 150, () => wheel(page));
  await clickLastWork(page);
  await sleep(350);
  const closed = await measure(page, `scroll-work-closed:${index}`, 150, () => wheel(page));
  return [open, closed];
};

const control = async (page: Page, index: number) => {
  await page.navigate(
    `data:text/html,${encodeURIComponent('<div style="width:80px;height:80px;background:red;animation:x 1s linear infinite"></div><style>@keyframes x{to{transform:translateX(500px)}}</style>')}`,
  );
  return measure(page, `control:${index}`, 900, async () => {});
};

const runScenario = async (page: Page, name: string, index: number) => {
  if (name === "control") return [await control(page, index)];
  if (name === "send-prompt") return [await sendPrompt(page, index)];
  if (name === "expand-work") return [await expandWork(page, index)];
  if (name === "expand-large-work") return [await expandLargeWork(page, index)];
  if (name === "scroll-work") return scrollWork(page, index);
  throw new Error(`Unknown scenario ${name}.`);
};

const executable = findBrowser("chrome") ?? findBrowser();
if (executable === undefined) throw new Error("No Chrome or Edge installation found.");
const browser = await launchBrowser({
  executable,
  visible: args.includes("--visible"),
  width: 1280,
  height: 800,
});
try {
  const target = await pickPage(browser.origin);
  const page = await Page.open(target.webSocketDebuggerUrl);
  await page.viewport({ width: 1280, height: 800, scale: 1, mobile: false });
  await page.colorScheme("dark");
  if (cpu !== 1) await page.cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
  const scenarios =
    scenario === "all" ? ["send-prompt", "expand-work", "expand-large-work", "scroll-work"] : [scenario];
  const results = [];
  for (const name of scenarios) {
    for (let index = 1; index <= runs; index++) results.push(...(await runScenario(page, name, index)));
  }
  console.log(JSON.stringify({ base, cpu, runs, results }, null, 2));
  const errors = page
    .drainConsole()
    .filter((entry) => entry.level === "error" || entry.level === "exception");
  if (errors.length > 0) console.error(JSON.stringify({ consoleErrors: errors }, null, 2));
  page.close();
} finally {
  await browser.close();
}
