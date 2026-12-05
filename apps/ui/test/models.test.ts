import type { HarnessStatus, ModelInfo, ProviderId } from "@cerium/protocol";
import { describe, expect, it } from "@effect/vitest";
import { Cause } from "effect";

import {
  accessLimit,
  allowedAccess,
  effortFor,
  effortsOf,
  findModels,
  MAX_AGENTS,
  modelKey,
  pickModel,
  pickModels,
  speedFor,
  speedsOf,
  switchTo,
} from "../src/features/composer/models.ts";
import { effortRouterFailureNote } from "../src/features/settings/EffortRouter.tsx";
import { keyStorageHint, routerHint } from "../src/features/settings/effortRouterModel.ts";
import { partitionHarnesses } from "../src/features/settings/harnessModel.ts";

const model = (provider: ModelInfo["provider"], id: string, extra: Partial<ModelInfo> = {}): ModelInfo => ({
  provider,
  id,
  label: id,
  efforts: [],
  ...extra,
});

const opus = model("claude", "opus", {
  efforts: ["low", "medium", "high", "max"],
  defaultEffort: "high",
  isDefault: true,
});
const haiku = model("claude", "haiku");
const luna = model("codex", "luna", { efforts: ["low", "medium", "high"] });

describe("effortFor", () => {
  it("keeps the effort the model has, else its default, else its strongest", () => {
    expect(effortFor(opus, "low")).toBe("low");
    expect(effortFor(luna, "max")).toBe("high");
    expect(effortFor(opus, undefined)).toBe("high");
    expect(effortFor(model("codex", "plain", { efforts: ["low", "medium"] }), "max")).toBe("medium");
  });
});

describe("speedFor", () => {
  const fastOpus = model("claude", "opus", { speeds: ["standard", "fast"], defaultSpeed: "standard" });
  const configuredFast = model("codex", "astra", {
    speeds: ["standard", "fast", "ultrafast"],
    defaultSpeed: "fast",
  });

  it("keeps the speed the model has, else its harness's default", () => {
    expect(speedFor(fastOpus, "fast")).toBe("fast");
    expect(speedFor(fastOpus, "ultrafast")).toBe("standard");
    expect(speedFor(configuredFast, undefined)).toBe("fast");
    expect(speedFor(configuredFast, "ultrafast")).toBe("ultrafast");
  });

  it("offers none for a model served at one speed", () => {
    expect(speedFor(haiku, "fast")).toBeUndefined();
    expect(speedFor(model("codex", "one", { speeds: ["standard"] }), "standard")).toBeUndefined();
  });

  it("lists every speed any of the models has, slowest first", () => {
    expect(speedsOf([configuredFast, haiku])).toEqual(["standard", "fast", "ultrafast"]);
    expect(speedsOf([haiku])).toEqual([]);
  });

  it("carries the speed over a switch where the new model has it", () => {
    expect(switchTo(fastOpus, "high", true, false, "fast")).toEqual({ model: "opus", speed: "fast" });
    expect(switchTo(haiku, undefined, true, false, "fast")).toEqual({ model: "haiku" });
  });
});

describe("switchTo", () => {
  it("carries the effort over where the new model has it", () => {
    expect(switchTo(opus, "medium", true)).toEqual({ model: "opus", effort: "medium" });
  });

  it("settles on the model's own effort when it lacks the one carried over", () => {
    expect(switchTo(luna, "max", true)).toEqual({ model: "luna", effort: "high" });
  });

  it("names no effort for a model that has none", () => {
    expect(switchTo(haiku, "high", true)).toEqual({ model: "haiku" });
  });

  it("keeps the thread's own effort when the harness can't change it", () => {
    expect(switchTo(opus, "low", false)).toEqual({ model: "opus", effort: "low" });
    expect(switchTo(opus, undefined, false)).toEqual({ model: "opus" });
  });
});

describe("pickModel", () => {
  const models = [opus, haiku, luna];

  it("keeps the chosen model while its harness can run it", () => {
    expect(pickModel(models, "codex/luna", new Set(["claude", "codex"]))?.id).toBe("luna");
  });

  it("falls back to the first usable harness's default", () => {
    expect(pickModel(models, "codex/luna", new Set(["claude"]))?.id).toBe("opus");
  });
});

describe("pickModels", () => {
  const all = [opus, haiku, luna, model("codex", "sol"), model("codex", "terra")];
  const both = new Set<ModelInfo["provider"]>(["claude", "codex"]);

  it("keeps each chosen model once, in the order chosen", () => {
    expect(pickModels(all, ["codex/luna", "claude/opus", "codex/luna"], both).map((each) => each.id)).toEqual(
      ["luna", "opus"],
    );
  });

  it("drops models whose harness can't run and ones no longer listed", () => {
    expect(
      pickModels(all, ["codex/luna", "claude/gone", "claude/opus"], new Set(["claude"])).map(
        (each) => each.id,
      ),
    ).toEqual(["opus"]);
  });

  it("starts no more than MAX_AGENTS", () => {
    expect(pickModels(all, all.map(modelKey), both)).toHaveLength(MAX_AGENTS);
  });
});

describe("effortsOf", () => {
  it("offers every effort any of the models has, weakest first", () => {
    expect(effortsOf([luna, opus, haiku])).toEqual(["low", "medium", "high", "max"]);
    expect(effortsOf([haiku])).toEqual([]);
  });
});

describe("findModels", () => {
  const sonnet = model("claude", "sonnet", { label: "Sonnet 5.5" });
  const cursorOpus = model("cursor", "claude-opus", { label: "Claude Opus 5.5" });
  const claudeOpus = model("claude", "opus", { label: "Opus 5.5" });
  const list = [sonnet, claudeOpus, luna, cursorOpus];

  it("puts labels that start with what's typed before ones that contain it", () => {
    expect(findModels(list, "opus")).toEqual([claudeOpus, cursorOpus]);
  });

  it("matches the harness's name with the model's, word by word", () => {
    expect(findModels(list, "cursor opus")).toEqual([cursorOpus]);
    expect(findModels(list, "CLAUDE")).toEqual([cursorOpus, sonnet, claudeOpus]);
  });

  it("finds none when a word matches nothing", () => {
    expect(findModels(list, "opus gemini")).toEqual([]);
  });
});

describe("access a harness can't run", () => {
  const limit = { blocks: ["ask", "acceptEdits", "auto"] as const, reason: "Muse can't sandbox commands" };
  const harnesses: ReadonlyArray<HarnessStatus> = [
    {
      _tag: "HarnessInstalled",
      provider: "muse",
      executablePath: "muse-bin.exe",
      version: "1.4.12",
      auth: { _tag: "LoggedIn" },
      limit: { blocks: [...limit.blocks], reason: limit.reason },
    },
    {
      _tag: "HarnessInstalled",
      provider: "claude",
      executablePath: "claude.exe",
      version: "3.1.0",
      auth: { _tag: "LoggedIn" },
    },
  ];

  it("limits a start that includes the harness, and nothing else", () => {
    expect(accessLimit(harnesses, [opus, model("muse", "spark")])).toEqual({
      blocks: ["ask", "acceptEdits", "auto"],
      reason: "Muse can't sandbox commands",
    });
    expect(accessLimit(harnesses, [opus])).toBeUndefined();
  });

  it("starts in Full access when the pick is a mode the harness can't run", () => {
    const limited = accessLimit(harnesses, [model("muse", "spark")]);
    expect(allowedAccess("auto", limited)).toBe("fullAccess");
    expect(allowedAccess("readOnly", limited)).toBe("readOnly");
    expect(allowedAccess("auto", undefined)).toBe("auto");
  });
});

const installed = (provider: ProviderId, loggedIn = true): HarnessStatus => ({
  _tag: "HarnessInstalled",
  provider,
  executablePath: `/usr/local/bin/${provider}`,
  version: "1.0.0",
  auth: loggedIn ? { _tag: "LoggedIn" } : { _tag: "LoggedOut" },
});

const missing = (provider: ProviderId): HarnessStatus => ({
  _tag: "HarnessMissing",
  provider,
  installHint: `Install ${provider}`,
});

describe("partitionHarnesses", () => {
  it("separates enabled harnesses from disabled ones and orders disabled ones by readiness", () => {
    const providers: ReadonlyArray<ProviderId> = [
      "claude",
      "codex",
      "muse",
      "cursor",
      "opencode",
      "copilot",
      "devin",
    ];
    const statuses: ReadonlyArray<HarnessStatus> = [
      installed("claude", true),
      installed("codex", true),
      missing("muse"),
      installed("cursor", false),
      installed("opencode", true),
      installed("copilot", true),
    ];
    const { enabled, disabled } = partitionHarnesses(providers, statuses, ["copilot", "codex"]);

    expect(enabled).toEqual(["claude", "opencode"]);
    expect(disabled).toEqual(["codex", "copilot", "cursor", "muse", "devin"]);
  });

  it("handles all enabled or all disabled cleanly", () => {
    const providers: ReadonlyArray<ProviderId> = ["claude", "codex"];
    const statuses = [installed("claude", true), installed("codex", true)];

    expect(partitionHarnesses(providers, statuses, [])).toEqual({
      enabled: ["claude", "codex"],
      disabled: [],
    });
    expect(partitionHarnesses(providers, statuses, ["claude", "codex"])).toEqual({
      enabled: [],
      disabled: ["claude", "codex"],
    });
  });

  it("treats tooOld installs as disabled even if auth were LoggedIn", () => {
    const statuses: ReadonlyArray<HarnessStatus> = [
      {
        _tag: "HarnessInstalled",
        provider: "antigravity",
        executablePath: "/usr/bin/agy",
        version: "1.4.8",
        versionStatus: "tooOld",
        updateCommand: "agy update",
        auth: { _tag: "LoggedIn" },
      },
    ];
    expect(partitionHarnesses(["antigravity"], statuses, [])).toEqual({
      enabled: [],
      disabled: ["antigravity"],
    });
  });
});

describe("effort router key warnings", () => {
  it("flags a router left enabled without a key, not a saved or still-loading key", () => {
    const base = { enabled: true, local: true, machineName: undefined } as const;
    expect(routerHint({ ...base, hasKey: false })?.attention).toBe(true);
    expect(routerHint({ ...base, enabled: false, hasKey: false })?.attention).toBe(false);
    expect(routerHint({ ...base, hasKey: undefined })).toBeUndefined();
    expect(routerHint({ ...base, hasKey: true })).toBeUndefined();
  });

  it.each([false, true])("warns about file storage whether or not a key is saved (%s)", (hasKey) => {
    expect(keyStorageHint({ protection: "file", hasKey })?.attention).toBe(true);
  });

  it.each(["encrypted", undefined] as const)("does not flag storage with %s protection", (protection) => {
    expect(keyStorageHint({ protection, hasKey: false })?.attention).toBe(false);
    expect(keyStorageHint({ protection, hasKey: true })).toBeUndefined();
  });
});

describe("effort router failure note", () => {
  it("reads the exact unknown-request defect as a machine too old for the router", () => {
    expect(effortRouterFailureNote(Cause.die("Unknown request tag: EffortRouterStatus"))).toBe(
      "Update Cerium on that computer to use the effort router.",
    );
  });

  it("does not match partial defects or causes of several reasons as an old machine", () => {
    expect(effortRouterFailureNote(Cause.die("Unknown request tag: EffortRouterStatus extra"))).not.toBe(
      "Update Cerium on that computer to use the effort router.",
    );
    const several = Cause.combine(
      Cause.die("Unknown request tag: EffortRouterStatus"),
      Cause.fail({ message: "Connection lost" }),
    );
    expect(effortRouterFailureNote(several)).not.toBe(
      "Update Cerium on that computer to use the effort router.",
    );
  });

  it("shows a defect string itself when it is not the unknown request", () => {
    expect(effortRouterFailureNote(Cause.die("backend exploded"))).toBe("backend exploded");
  });

  it("falls back to the failure's message when the squash carries one", () => {
    expect(effortRouterFailureNote(Cause.fail({ message: "Connection lost" }))).toBe("Connection lost");
  });
});
