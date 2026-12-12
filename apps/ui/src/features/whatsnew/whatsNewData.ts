import changelog from "../../../../../CHANGELOG.md?raw";
import { parseChangelog } from "./model.ts";
export { WhatsNew } from "./WhatsNew.tsx";

export const changes = parseChangelog(changelog);
