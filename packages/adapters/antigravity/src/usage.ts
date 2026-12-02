import { probeWorkspace } from "@cerium/acp";
import { compareVersions, type SubscriptionReport } from "@cerium/harness";
import type { UsageMeter } from "@cerium/protocol";
import { Effect, Option, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { antigravityHarness, failure } from "./manifest.ts";
import { loginRequired } from "./probe.ts";

const Bucket = Schema.Struct({
  name: Schema.NonEmptyString,
  window: Schema.String,
  disabled: Schema.optionalKey(Schema.Boolean),
  remaining_fraction: Schema.optionalKey(
    Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(1)),
  ),
  reset_time: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const decodeUsage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      status: Schema.Literal("SUCCESS"),
      command: Schema.Struct({
        name: Schema.Literal("usage"),
        data: Schema.Struct({
          groups: Schema.Array(Schema.Struct({ name: Schema.NonEmptyString, buckets: Schema.Array(Bucket) })),
        }),
      }),
    }),
  ),
);

const meterOf = (group: string, bucket: typeof Bucket.Type): ReadonlyArray<UsageMeter> => {
  if (bucket.disabled || bucket.remaining_fraction === undefined) return [];
  const { name, window } = bucket;
  const windowMinutes = window === "5h" ? 5 * 60 : window === "weekly" ? 7 * 24 * 60 : undefined;
  const label = window === "5h" ? "5-hour limit" : window === "weekly" ? "Weekly limit" : name;
  // agy emits the Unix epoch for a bucket that has no reset scheduled.
  const resetsAt = Date.parse(bucket.reset_time ?? "");
  return [
    {
      label: `${label} \u00b7 ${group}`,
      usedPercent: (1 - bucket.remaining_fraction) * 100,
      ...(resetsAt > 0 ? { resetsAt } : {}),
      ...(windowMinutes === undefined ? {} : { windowMinutes }),
    },
  ];
};

/** Reads account quota through Google's CLI without sending a model prompt or handling credentials. */
export const readAntigravityUsage = Effect.fn("Antigravity.usage")(
  function* (executable: string, version: string) {
    // 1.5.11 fixed the built-in /usage command hanging for API-key accounts. 1.5.22 added its alias.
    if (compareVersions(version, "1.5.11") < 0) {
      return yield* failure("Run `agy update` to read Antigravity account usage.");
    }
    const args =
      compareVersions(version, "1.5.22") >= 0
        ? ["usage", "--json"]
        : ["-p", "/usage", "--output-format", "json"];
    const cwd = yield* probeWorkspace(antigravityHarness);
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner
      .spawn(ChildProcess.make(executable, args, { cwd, stdin: "ignore" }))
      .pipe(Effect.mapError(() => failure("Could not run the Antigravity usage command.")));
    const [stdout, stderr, exit] = yield* Effect.all(
      [
        Stream.mkString(child.stdout.pipe(Stream.decodeText())),
        Stream.mkString(child.stderr.pipe(Stream.decodeText())),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    ).pipe(Effect.mapError(() => failure("Could not read the Antigravity usage command's result.")));
    if (exit !== 0) {
      const diagnostics = `${stderr}\n${stdout}`;
      if (/GEMINI_API_KEY/i.test(diagnostics) && /AI Studio/i.test(diagnostics)) {
        return Option.none<SubscriptionReport>();
      }
      if (/please sign in to view account usage|authentication required/i.test(diagnostics)) {
        return yield* loginRequired();
      }
      return yield* failure(`Antigravity could not report its account usage (exit ${exit}).`);
    }

    // The human-readable response rounds the remaining percentage. Read the structured fractions.
    const { command } = yield* decodeUsage(stdout).pipe(
      Effect.mapError(() => failure("Antigravity returned unexpected account usage data.")),
    );
    const meters = command.data.groups.flatMap((group) =>
      group.buckets.flatMap((bucket) => meterOf(group.name, bucket)),
    );
    return meters.length === 0 ? Option.none<SubscriptionReport>() : Option.some({ meters });
  },
  Effect.scoped,
  Effect.timeoutOrElse({
    duration: "20 seconds",
    orElse: () => Effect.fail(failure("Antigravity did not report its account usage in time.")),
  }),
);
