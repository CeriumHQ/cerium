import { Button, Panel } from "as-one";
import { useState } from "react";
import type { Pair } from "./pictures";
import { useWorn } from "./useDark";

// Where the finding lies in the picture.
const at = {
  left: `${(13 / 1140) * 100}%`,
  top: `${(422 / 1003) * 100}%`,
  width: `${(1113 / 1140) * 100}%`,
  height: `${(180 / 1003) * 100}%`,
};
const alt =
  "Code changes in holds.ts inside Cerium. GPT on Codex left two inline review notes: the seat count is read outside the database transaction, and SoldOut is never imported. Each note has Send to agent and Dismiss buttons.";

export function Review({ picture: pictures, finding }: { picture: Pair; finding: Pair }) {
  const picture = useWorn(pictures);
  const { now: src } = useWorn(finding);
  const [open, setOpen] = useState(false);
  return (
    <div className="review-picture">
      <div className="review-in">
        <img className="by-day" src={picture.light} loading="lazy" width={1642} height={1444} alt={alt} />
        <img className="by-night" src={picture.dark} loading="lazy" width={1642} height={1444} alt={alt} />
        <button
          type="button"
          className="spot"
          style={at}
          aria-label="The count is read outside the transaction. View closer"
          onClick={() => setOpen(true)}
        >
          {src && <img data-same="finding" src={src} alt="" />}
          <span className="spot-mark" aria-hidden="true">
            <svg
              viewBox="0 0 18 18"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            >
              <path d="M9 4v10M4 9h10" />
            </svg>
          </span>
        </button>
      </div>
      <Panel modal open={open} onOpenChange={setOpen} className="closer">
        <div className="closer-picture">
          <img data-same="finding" src={src} style={{ aspectRatio: "1113 / 180" }} alt="" />
        </div>
        <div className="closer-words">
          <h2>Catch what the first agent missed</h2>
          <p>
            Claude fixed the booking bug, and GPT spotted that two buyers could still claim the last seat.
            Click Send to agent to add the note to your next message, or Dismiss to hide it.
          </p>
        </div>
        <footer>
          <span />
          <Button weight="soft" onClick={() => setOpen(false)}>
            Close
          </Button>
        </footer>
      </Panel>
    </div>
  );
}
