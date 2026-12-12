import { useAtom, useAtomValue } from "@effect/atom-react";
import { useEffect, useRef, useState } from "react";

import { BUILD_VERSION, WEB } from "../../backend/target.ts";
import { remember, stored } from "../../lib/storage.ts";
import { windowCoveredAtom } from "../onboarding/state.ts";
import { opensAfterUpdate, SEEN_KEY, seenValue, unseenIds } from "./model.ts";
import { whatsNewOpenAtom } from "./state.ts";

type WhatsNewModule = typeof import("./whatsNewData.ts");
const CHECKED_VERSION_KEY = "cerium:whats-new-version";

let loadingData: Promise<WhatsNewModule> | undefined;
const loadWhatsNew = () => (loadingData ??= import("./whatsNewData.ts"));

/** How long after the window shows the panel opens: once the launch screen's mark has landed. */
const SETTLE_MS = 900;

/**
 * Owns the What's new panel: it opens by itself when a new build brought changes this computer hasn't
 * shown, once the launch screen and the welcome have given the window over, and whenever
 * `whatsNewOpenAtom` is set. What was new when the window opened stays marked so until it closes.
 */
export function WhatsNewHost() {
  const [open, setOpen] = useAtom(whatsNewOpenAtom);
  const covered = useAtomValue(windowCoveredAtom);
  const [loaded, setLoaded] = useState<{
    readonly mod: WhatsNewModule;
    readonly unseen: ReadonlySet<string>;
  }>();
  const offered = useRef(false);

  // Defer loading CHANGELOG.md (~332 KB) until the user opens What's new or a new desktop build starts.
  useEffect(() => {
    if (loaded !== undefined) return;
    const needsUpgradeCheck =
      !covered && !WEB && (stored(SEEN_KEY) === undefined || stored(CHECKED_VERSION_KEY) !== BUILD_VERSION);
    if (!open && !needsUpgradeCheck) return;
    let active = true;
    void loadWhatsNew().then((mod) => {
      if (!active) return;
      const unseen = unseenIds(mod.changes, stored(SEEN_KEY));
      setLoaded({ mod, unseen });
    });
    return () => {
      active = false;
    };
  }, [open, covered, loaded]);

  useEffect(() => {
    if (covered || offered.current || loaded === undefined) return;
    const { mod, unseen } = loaded;
    // A first run only notes what the build holds: it's all simply how Cerium is.
    if (stored(SEEN_KEY) === undefined) remember(SEEN_KEY, seenValue(mod.changes));
    remember(CHECKED_VERSION_KEY, BUILD_VERSION);
    // The web client updates unannounced, as a page does.
    if (WEB || !opensAfterUpdate(unseen.size, BUILD_VERSION)) return;
    // Once only: the welcome opened again later doesn't bring it back.
    const timer = setTimeout(() => {
      offered.current = true;
      setOpen(true);
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [covered, loaded, setOpen]);

  useEffect(() => {
    if (open && loaded !== undefined) {
      remember(SEEN_KEY, seenValue(loaded.mod.changes));
      remember(CHECKED_VERSION_KEY, BUILD_VERSION);
    }
  }, [open, loaded]);

  if (loaded === undefined) return null;
  const { WhatsNew, changes } = loaded.mod;
  return (
    <WhatsNew
      open={open}
      onOpenChange={setOpen}
      changes={changes}
      unseen={loaded.unseen}
      version={BUILD_VERSION}
    />
  );
}
