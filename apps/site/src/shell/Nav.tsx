import { Button, TopNav } from "as-one";
import { useSyncExternalStore } from "react";
import { Star } from "./Star";
import { parts, repo } from "./links";
import { Wordmark } from "./Wordmark";

const listen = (tell: () => void) => {
  addEventListener("scroll", tell, { passive: true });
  addEventListener("resize", tell);
  return () => {
    removeEventListener("scroll", tell);
    removeEventListener("resize", tell);
  };
};
/** The part of the page that is being read: the last one whose top is in the upper third, so that a part that was jumped to is the one. */
const reading = () =>
  [...document.querySelectorAll("main > section")].findLast(
    (part) => part.getBoundingClientRect().top < innerHeight / 3,
  )?.id ?? "";

export function Nav() {
  const here = useSyncExternalStore(listen, reading, () => "");
  return (
    <TopNav.Root collapseAt={880} sticky className="bar">
      <TopNav.Brand href="/">
        <Wordmark height={25} />
      </TopNav.Brand>
      <TopNav.Links aria-label="Main navigation">
        {parts.map(({ id, name }) => (
          <TopNav.Link key={id} href={`/#${id}`} current={id === here}>
            {name}
          </TopNav.Link>
        ))}
        {/* Where the bar has no room for the button. */}
        <TopNav.Link href={repo} className="in-drawer">
          Star on GitHub
        </TopNav.Link>
      </TopNav.Links>
      <TopNav.Actions>
        <Star bar />
        <Button href="/downloads/">Download</Button>
      </TopNav.Actions>
    </TopNav.Root>
  );
}
