import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";

import { LocalBackend, localConnectionAtom } from "../../backend/client.ts";

const discordPresenceAvailable = LocalBackend.runtime.atom((get) => {
  get(localConnectionAtom);
  return LocalBackend.use((client) => client("DiscordPresenceAvailable", undefined));
});

export const useDiscordPresenceAvailable = () =>
  AsyncResult.getOrElse(useAtomValue(discordPresenceAvailable), () => false);
