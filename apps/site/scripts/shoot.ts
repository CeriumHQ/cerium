// Takes the website's pictures of the app, in every theme, from the threads `stage.ts` staged: the
// app as it opens, the thread a lead hands work out in, a turn another lab reviewed, and an
// automation, as a desktop window and as a phone shows them. Run it again whenever the app's interface changes.
//
//   node apps/site/scripts/shoot.ts <dir> [palette...]
//
// `<dir>` is the staged folder, with a backend running over it (see stage.ts) and the UI's dev server
// up. Pictures go to src/media/app as <name>-<palette>.webp; with no palette named, every theme's.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { palettes } from "../src/palette.ts";

const [target, ...named] = process.argv.slice(2);
if (target === undefined) {
  console.error("shoot needs the folder stage.ts staged.");
  process.exit(1);
}
const dir = resolve(target);
const out = join(import.meta.dirname, "..", "src", "media", "app");
const capture = join(import.meta.dirname, "capture.ts");
const ui = process.env["CERIUM_UI"];
const only = process.env["CERIUM_SHOTS"]
  ?.split(",")
  .map((name) => name.trim())
  .filter((name) => name.length > 0);
// The moment the staged work ended, so every picture reads "now" and "1h" as the first did.
const clock = readFileSync(join(dir, "staged-at"), "utf8").trim();

const THREAD = "click=Add rate limiting to jobs";
const EFFORT_THREAD = "click=Fix window boundary race";
const COMPUTER_THREAD = "click=Verify dark-mode contrast in Safari & Figma";
const FAILOVER = "click=Refactor retry scheduler";
const CI_FIX = "click=Fix failing CI on main";
const REVIEWED = "click=Add AbortSignal cancellation";
/** The pointer leaves what it clicked for an empty part of the sidebar, so nothing is drawn hovered. */
const REST = ["hover=@190,910", "sleep=1200"];
/** One element's picture: a JSON step, since a selector may hold an `=`. */
const crop = (selector: string, name: string) => JSON.stringify({ action: "shot", selector, value: name });
/** A turn's changed files with the review under them. */
const REVIEW = 'section:has(> section[aria-label^="Review by"])';
const SOURCE_CONTROL = 'aside:has(button[aria-label="Review"])';
const LIMITS = 'div:has(> [data-setting="limit-policy"])';
const TEAMS_CARD = 'div:has(> div > input[aria-label="Team name"])';
const EFFORT_ROUTER = 'div:has(> [data-setting="effort-router-enabled"])';
const COMPUTER_USE = 'div:has(> [data-setting="computer-use-enabled"])';

const DESKTOP = "1440x960";
const PHONE = "412x892";

const include = (name: string) => only === undefined || only.includes(name);

const shots = (
  palette: string,
): ReadonlyArray<readonly [size: string, scale: number, ...steps: Array<string>]> => {
  const plan: Array<readonly [size: string, scale: number, ...steps: Array<string>]> = [];
  const mainSteps: Array<string> = [];
  if (include("home")) mainSteps.push(`shot=home-${palette}`);
  if (include("thread")) mainSteps.push(THREAD, ...REST, `shot=thread-${palette}`);
  if (include("effort-thread"))
    mainSteps.push(
      EFFORT_THREAD,
      "sleep=800",
      "hover=High effort",
      "sleep=600",
      `shot=effort-thread-${palette}`,
    );
  if (include("computer-thread"))
    mainSteps.push(COMPUTER_THREAD, "sleep=800", "click=Worked", ...REST, `shot=computer-thread-${palette}`);
  if (include("failover")) mainSteps.push(FAILOVER, ...REST, `shot=failover-${palette}`);
  if (include("ci-fix")) mainSteps.push(CI_FIX, ...REST, `shot=ci-fix-${palette}`);
  if (include("review")) mainSteps.push(REVIEWED, ...REST, crop(REVIEW, `review-${palette}`));
  if (mainSteps.length > 0) plan.push([DESKTOP, 2, ...mainSteps]);

  if (include("teams")) {
    plan.push([
      DESKTOP,
      2,
      "click=Settings",
      "sleep=900",
      "click=Teams",
      "sleep=1200",
      "hover=@500,720",
      "sleep=400",
      crop(TEAMS_CARD, `teams-${palette}`),
    ]);
  }
  if (include("effort") || include("computer")) {
    const capSteps: Array<string> = [
      "click=Settings",
      "sleep=900",
      "click=Capabilities",
      "sleep=1200",
      "hover=@500,720",
      "sleep=400",
    ];
    if (include("effort")) capSteps.push(crop(EFFORT_ROUTER, `effort-${palette}`));
    if (include("computer")) capSteps.push(crop(COMPUTER_USE, `computer-${palette}`));
    plan.push(["1440x1200", 2, ...capSteps]);
  }

  if (include("source-control")) {
    plan.push([
      "1440x430",
      2,
      REVIEWED,
      "sleep=600",
      "click=Panels",
      "sleep=400",
      "click=Source control",
      "sleep=1200",
      ...REST,
      crop(SOURCE_CONTROL, `source-control-${palette}`),
    ]);
  }
  if (include("limits")) {
    plan.push([
      DESKTOP,
      2,
      "click=Settings",
      "sleep=900",
      "click=Usage",
      "sleep=1200",
      "hover=@500,720",
      "sleep=400",
      crop(LIMITS, `limits-${palette}`),
    ]);
  }
  if (include("automation")) {
    // A shorter window, so the automation's panel ends where what it holds does.
    plan.push([
      "1440x770",
      2,
      "click=Automations",
      "sleep=1200",
      "click=Fix failing CI",
      "hover=@500,600",
      "sleep=1200",
      crop("main aside", `automation-${palette}`),
    ]);
  }
  if (include("home-phone") || include("thread-phone")) {
    const phoneSteps: Array<string> = [];
    if (include("home-phone")) phoneSteps.push(`shot=home-${palette}-phone`);
    if (include("thread-phone")) phoneSteps.push(THREAD, "sleep=1500", `shot=thread-${palette}-phone`);
    plan.push([PHONE, 3, ...phoneSteps]);
  }
  if (include("effort-thread-phone")) {
    plan.push([PHONE, 3, EFFORT_THREAD, "sleep=1500", `shot=effort-thread-${palette}-phone`]);
  }
  if (include("computer-thread-phone")) {
    plan.push([
      PHONE,
      3,
      COMPUTER_THREAD,
      "sleep=1000",
      "click=Worked",
      "sleep=800",
      `shot=computer-thread-${palette}-phone`,
    ]);
  }
  if (include("review-phone")) {
    // A taller phone, so the whole review shows below the thread's header.
    plan.push(["412x1200", 3, REVIEWED, "sleep=1500", crop(REVIEW, `review-${palette}-phone`)]);
  }
  return plan;
};

for (const palette of named.length > 0 ? named : palettes) {
  for (const [size, scale, ...steps] of shots(palette)) {
    execFileSync(
      process.execPath,
      [
        capture,
        `--connection=${join(dir, "connection.json")}`,
        ...(ui === undefined ? [] : [`--ui=${ui}`]),
        `--out=${out}`,
        `--size=${size}`,
        `--scale=${scale}`,
        `--palette=${palette}`,
        `--clock=${clock}`,
        "--opaque",
        "--format=webp",
        "sleep=2500",
        ...steps,
      ],
      { stdio: ["ignore", "ignore", "inherit"] },
    );
  }
  console.log(`Shot ${palette}.`);
}
