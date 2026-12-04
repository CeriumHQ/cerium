import { HarnessFailure } from "@cerium/harness";
import { Effect } from "effect";

// Muse cannot exclude configured MCP servers, so it cannot run private completions.
export const completeWithMuse = () =>
  Effect.fail(
    new HarnessFailure({
      provider: "muse",
      message: "Muse Code does not support private background completions",
      cause: undefined,
    }),
  );
