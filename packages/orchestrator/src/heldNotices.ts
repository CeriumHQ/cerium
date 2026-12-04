import { AgentId, type InputItem } from "@cerium/protocol";
import { Option, Schema } from "effect";

/** Prefix of a `NoticeHeld` id that encodes a grouped child's structured result. */
export const childPrefix = "child-result:";
const childKey = Schema.Tuple([Schema.NonEmptyString, AgentId, Schema.NonEmptyString]);
const decodeChildKey = Schema.decodeUnknownOption(Schema.fromJsonString(childKey));

/** Prefix of a `NoticeHeld` id for project-run news, with the generation it replaces after `|`. */
export const runNoticePrefix = "run-notice:";

/** The identity a held input keeps across a restart, including a child result's synthetic one. */
export const heldItemId = (item: InputItem): string | undefined =>
  item._tag === "SystemNotice" || item._tag === "FromAgent"
    ? item.id
    : item._tag === "ChildFinishedTurn" && item.requestId !== undefined
      ? childPrefix + JSON.stringify([item.requestId, item.agentId, item.role])
      : undefined;

/** What a stored notice was when held: a structured child result when its id encodes one. */
export const decodeHeldNotice = (id: string, text: string): InputItem => {
  if (id.startsWith(childPrefix)) {
    const key = Option.getOrUndefined(decodeChildKey(id.slice(childPrefix.length)));
    if (key !== undefined) {
      const [requestId, agentId, role] = key;
      return { _tag: "ChildFinishedTurn", requestId, agentId, role, text };
    }
  }
  return { _tag: "SystemNotice", id, text };
};

/** The generation of a run notice id, before the predecessor it names; none for other notices. */
export const runNoticeGeneration = (id: string): string | undefined => {
  if (!id.startsWith(runNoticePrefix)) return undefined;
  const rest = id.slice(runNoticePrefix.length);
  const at = rest.indexOf("|");
  return (at === -1 ? rest : rest.slice(0, at)) || undefined;
};

/** The generation this run notice replaces, encoded after `|`; none when it replaces none. */
export const supersededRunNotice = (id: string): string | undefined => {
  if (!id.startsWith(runNoticePrefix)) return undefined;
  const at = id.indexOf("|");
  return at === -1 ? undefined : id.slice(at + 1) || undefined;
};
