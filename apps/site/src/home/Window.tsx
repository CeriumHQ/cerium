import { Button, Panel } from "as-one";
import { useState } from "react";
import type { Worn } from "./pictures";
import spots from "./spots.json";
import { useDark } from "./useDark";

const sizes = "(max-width: 700px) 300vw, (max-width: 2060px) 1360px, 66vw";

/** The real app. */
function Picture({ worn: { set, src }, alt }: { worn: Worn; alt: string }) {
  return (["light", "dark"] as const).map((scheme) => (
    <img
      key={scheme}
      className={scheme === "light" ? "by-day" : "by-night"}
      // Both lazy, so that only the one that shows is fetched.
      loading="lazy"
      fetchPriority="high"
      sizes={sizes}
      srcSet={set[scheme]}
      src={src[scheme]}
      alt={alt}
      width={2880}
      height={1800}
    />
  ));
}

/** Press a part of the picture, and that part comes up close. */
export function Window({ worn, alt }: { worn: Worn; alt: string }) {
  const dark = useDark();
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState(false);
  const spot = spots[at]!;
  const src = (id: string) => worn.close[id]![dark ? "dark" : "light"];
  return (
    <div className="window-in">
      <Picture worn={worn} alt={alt} />
      <div className="spots">
        {spots.map(({ id, box, title }, i) => (
          <button
            key={id}
            type="button"
            className="spot"
            data-spot={id}
            aria-label={`${title}. View closer`}
            style={{
              left: `${box[0]! / 20}%`,
              top: `${box[1]! / 12.5}%`,
              width: `${box[2]! / 20}%`,
              height: `${box[3]! / 12.5}%`,
            }}
            onClick={() => {
              setAt(i);
              setOpen(true);
            }}
          >
            {dark !== undefined && <img data-same={id} src={src(id)} alt="" />}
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
        ))}
        <Panel modal open={open} onOpenChange={setOpen} className="closer">
          <div className="closer-picture" data-spot={spot.id}>
            <img
              data-same={spot.id}
              src={src(spot.id)}
              style={{ aspectRatio: `${spot.box[2]} / ${spot.box[3]}` }}
              alt=""
            />
          </div>
          <div className="closer-words">
            <h2>{spot.title}</h2>
            <p>{spot.text}</p>
          </div>
          <footer>
            <span className="quiet">{`${at + 1} of ${spots.length}`}</span>
            <Button weight="soft" onClick={() => setOpen(false)}>
              Close
            </Button>
            <Button onClick={() => setAt((at + 1) % spots.length)}>Next</Button>
          </footer>
        </Panel>
      </div>
    </div>
  );
}
