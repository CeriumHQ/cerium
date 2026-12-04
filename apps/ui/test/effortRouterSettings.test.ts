import { describe, expect, it } from "@effect/vitest";
import { Cause } from "effect";

import { advisorModelHint } from "../src/features/settings/advisorModel.ts";
import { effortRouterFailureNote } from "../src/features/settings/EffortRouter.tsx";
import {
  keyStorageHint,
  OPENROUTER_KEYS_URL,
  routerHint,
} from "../src/features/settings/effortRouterModel.ts";

describe("effort router hint", () => {
  const base = { enabled: false, hasKey: false, local: true, machineName: undefined } as const;

  it("says nothing while the status loads or once a key is saved", () => {
    expect(routerHint({ ...base, hasKey: undefined })).toBeUndefined();
    expect(routerHint({ ...base, hasKey: true })).toBeUndefined();
    expect(routerHint({ ...base, hasKey: true, enabled: true })).toBeUndefined();
  });

  it("tells this computer that saving a key turns the router on", () => {
    expect(routerHint(base)).toEqual({
      text: "Turns on when you save an OpenRouter key below.",
      attention: false,
    });
  });

  it("points another device at the computer that holds the key", () => {
    expect(routerHint({ ...base, local: false, machineName: "Studio" })?.text).toBe(
      "Needs an OpenRouter key from Studio.",
    );
    expect(routerHint({ ...base, local: false })?.text).toBe("Needs an OpenRouter key from that computer.");
  });

  it("flags a router left on without a key", () => {
    expect(routerHint({ ...base, enabled: true })).toMatchObject({ attention: true });
  });

  it("links to OpenRouter's own key page", () => {
    expect(new URL(OPENROUTER_KEYS_URL).hostname).toBe("openrouter.ai");
  });
});

describe("effort router key storage hint", () => {
  it("claims encryption only when the vault reports OS-encrypted storage", () => {
    expect(keyStorageHint({ protection: "encrypted", hasKey: false })).toEqual({
      text: "Kept encrypted in your system keychain and sent only to OpenRouter.",
      attention: false,
    });
    expect(keyStorageHint({ protection: "encrypted", hasKey: true })).toBeUndefined();
  });

  it("warns about unencrypted file storage both before and after saving", () => {
    const before = keyStorageHint({ protection: "file", hasKey: false });
    expect(before?.attention).toBe(true);
    expect(before?.text).toContain("unencrypted");
    const after = keyStorageHint({ protection: "file", hasKey: true });
    expect(after?.attention).toBe(true);
    expect(after?.text).toContain("unencrypted");
  });

  it("avoids claiming encryption when protection is unknown", () => {
    const unknown = keyStorageHint({ protection: undefined, hasKey: false });
    expect(unknown?.attention).toBe(false);
    expect(unknown?.text.toLowerCase()).not.toContain("encrypted");
    expect(keyStorageHint({ protection: undefined, hasKey: true })).toBeUndefined();
  });
});

describe("advisor model hint", () => {
  const picked = { provider: "claude", model: "claude-opus-5-5" } as const;

  it("asks for a model when none is chosen", () => {
    expect(advisorModelHint({ picked: undefined, listed: false, idle: false, loading: false })).toBe(
      "Choose a model so agents can ask it.",
    );
  });

  it("warns when the pick's harness can't run", () => {
    expect(advisorModelHint({ picked, listed: true, idle: true, loading: false })).toBe(
      "Claude can't run right now.",
    );
  });

  it("warns when the picked model is no longer listed, once the lists have arrived", () => {
    expect(advisorModelHint({ picked, listed: false, idle: false, loading: false })).toBe(
      "claude-opus-5-5 isn't offered anymore. Choose another model.",
    );
    expect(advisorModelHint({ picked, listed: false, idle: false, loading: true })).toBeUndefined();
  });

  it("says nothing for a listed model whose harness runs", () => {
    expect(advisorModelHint({ picked, listed: true, idle: false, loading: false })).toBeUndefined();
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
