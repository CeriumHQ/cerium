import { Button } from "as-one";
import { repo } from "./links";

const star = (
  <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
    <path d="m9 2.2 2.05 4.3 4.7.62-3.44 3.28.85 4.68L9 12.8l-4.16 2.28.85-4.68L2.25 7.12l4.7-.62z" />
  </svg>
);

/** To the repository, where a star is one press away. In the bar it is small, and elsewhere as tall as what it stands beside. */
export function Star({ bar, weight = "soft" }: { bar?: boolean; weight?: "soft" | "bare" }) {
  return (
    <Button
      href={repo}
      target="_blank"
      rel="noopener"
      weight={weight}
      icon={star}
      className={bar ? "star" : "star tall"}
    >
      Star on GitHub
    </Button>
  );
}
