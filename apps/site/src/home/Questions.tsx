import { Accordion } from "as-one";

export function Questions() {
  return (
    <Accordion.Root className="ask-all">
      <Accordion.Section title="What does Cerium cost?">
        <p>
          Cerium is free and open source. You keep paying for the coding agents you already subscribe to,
          under their own plans and terms.
        </p>
      </Accordion.Section>
      <Accordion.Section title="Where does my code go?">
        <p>
          By default, Cerium stores your threads locally on your computer. Each coding agent talks directly to
          its own provider just as it normally does, without going through Cerium. There is no usage tracking.
        </p>
      </Accordion.Section>
      <Accordion.Section title="Can I check on my agents from my phone?">
        <p>
          Yes. Sign in to the same Cerium account on your computer and in your phone’s browser. As long as
          your computer stays awake and online, you can read along, approve requests, and send follow up
          messages.
        </p>
        <p>
          Remote access syncs your threads through Cerium’s server. The connection is encrypted, but the
          synced data is not end to end encrypted, which means the server can read it. You can export or
          delete your synced data at any time in Settings.
        </p>
      </Accordion.Section>
      <Accordion.Section title="What happens if an agent hits its usage limit?">
        <p>
          You can hand the thread over to another agent and keep working without losing your files. Longer
          conversations are summarized during the switch, and earlier tool output does not carry over.
        </p>
      </Accordion.Section>
    </Accordion.Root>
  );
}
