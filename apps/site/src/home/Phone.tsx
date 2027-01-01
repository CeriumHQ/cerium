import { Button, Panel } from "as-one";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Iphone } from "./Iphone";
import type { Pair } from "./pictures";
import { useWorn } from "./useDark";

const Plus = () => (
  <span className="spot-mark" aria-hidden="true">
    <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <path d="M9 4v10M4 9h10" />
    </svg>
  </span>
);

/** A box in the picture of the phone, which is 1206 by 2622. */
const box = (left: number, top: number, width: number, height: number): CSSProperties => ({
  left: `${(left / 1206) * 100}%`,
  top: `${(top / 2622) * 100}%`,
  width: `${(width / 1206) * 100}%`,
  height: `${(height / 2622) * 100}%`,
});
/** From one height to another, out of the whole picture. */
const band = (from: number, to: number): CSSProperties => ({
  clipPath: `inset(${(from / 2622) * 100}% 0 ${(1 - to / 2622) * 100}%)`,
});
// The rows under the one that waits are the same in both pictures, and 234 higher once it is allowed.
const ROWS = [900, 1786] as const;

const waits =
  "Cerium on an iPhone. One thread is waiting for approval to run a database migration, while another has four agents working.";
const works =
  "Cerium on an iPhone. Nothing is waiting for approval. Both the approved thread and the thread with four agents are running.";

/** The app on a phone. The thread that waits opens out of its row, and can be allowed there or in the row. */
export function Phone(pictures: Record<"inbox" | "row" | "thread" | "allowed", Pair>) {
  const inbox = useWorn(pictures.inbox);
  const after = useWorn(pictures.allowed);
  const row = useWorn(pictures.row);
  const thread = useWorn(pictures.thread);
  const [open, setOpen] = useState(false);
  const [allowed, setAllowed] = useState(false);

  // The button that was pressed is gone after it, so the keyboard goes on from the one that takes its place.
  const again = useRef<HTMLButtonElement>(null);
  const waiting = useRef<HTMLButtonElement>(null);
  const was = useRef(allowed);
  useEffect(() => {
    if (was.current === allowed) return;
    was.current = allowed;
    (allowed ? again : waiting).current?.focus({ preventScroll: true });
  }, [allowed]);

  // So that it is there when the row opens.
  useEffect(() => {
    if (thread.now) new Image().src = thread.now;
  }, [thread.now]);

  // From the thread, it first goes back into the row it came from. Then the row changes.
  const phone = useRef<HTMLDivElement>(null);
  const [going, setGoing] = useState(false);
  useEffect(() => {
    if (!going || open) return;
    let frame = requestAnimationFrame(function look() {
      if (phone.current?.querySelector(".phone-thread")) return void (frame = requestAnimationFrame(look));
      setGoing(false);
      setAllowed(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [going, open]);
  const allow = () => {
    if (!open) return setAllowed(true);
    setGoing(true);
    setOpen(false);
  };
  const both = (style: CSSProperties, className = "") =>
    (["light", "dark"] as const).map((scheme) => (
      <img
        key={scheme}
        className={`${scheme === "light" ? "by-day" : "by-night"} ${className}`}
        src={after[scheme]}
        style={style}
        loading="lazy"
        alt=""
      />
    ));

  return (
    <div className="phone-by">
      <Iphone>
        <div ref={phone} className="phone" data-allowed={allowed || undefined}>
          <img
            className="by-day"
            src={inbox.light}
            loading="lazy"
            width={1206}
            height={2622}
            alt={allowed ? works : waits}
          />
          <img
            className="by-night"
            src={inbox.dark}
            loading="lazy"
            width={1206}
            height={2622}
            alt={allowed ? works : waits}
          />
          <div className="phone-after" aria-hidden="true">
            {both(band(0, ROWS[0]), "phone-fades")}
            <span className="phone-ground phone-fades" style={box(0, ROWS[0], 1206, 234)} />
            <span className="phone-ground" style={box(0, ROWS[0] + 234, 1206, ROWS[1] - ROWS[0])} />
            {both(band(...ROWS), "phone-rows")}
            {both(band(2355, 2622), "phone-fades")}
          </div>
          <button
            ref={waiting}
            type="button"
            className="spot"
            data-at="row"
            style={box(18, 708, 1170, 314)}
            hidden={allowed}
            aria-label="Open Add deposits to bookings"
            onClick={() => {
              setGoing(false);
              setOpen(true);
            }}
          >
            {row.now && <img src={row.now} alt="" />}
            <Plus />
          </button>
          {!allowed && !open && (
            <button
              type="button"
              className="spot"
              data-at="allow"
              style={box(150, 888, 195, 108)}
              aria-label="Allow bun run db:migrate"
              onClick={allow}
            />
          )}
          <Panel
            persistent
            open={open}
            onOpenChange={setOpen}
            className="phone-thread"
            aria-label="Add deposits to bookings"
          >
            <img
              src={thread.now}
              alt="Inside the thread on a phone. The agent wrote a database migration and asks for permission before running it on the local database."
            />
            <button
              type="button"
              className="spot"
              data-at="back"
              style={box(6, 195, 129, 129)}
              aria-label="Back to inbox"
              onClick={() => setOpen(false)}
            />
            <button
              type="button"
              className="spot"
              data-at="allow"
              style={box(85, 1667, 186, 123)}
              aria-label="Allow command"
              onClick={allow}
            >
              <Plus />
            </button>
          </Panel>
        </div>
      </Iphone>
      <div className="phone-again" role="status">
        {allowed && (
          <Button ref={again} weight="soft" onClick={() => setAllowed(false)}>
            Try again
          </Button>
        )}
      </div>
    </div>
  );
}
