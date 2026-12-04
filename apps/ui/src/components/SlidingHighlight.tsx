import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * The selected item's background, one shape that slides from the item that was selected to the one
 * that is, instead of jumping between them. It sits under the item inside `within` marked
 * `data-highlight-active`, and fades out while none is. `within` is positioned (`relative`) and
 * isolated (`isolate`), so the highlight stays under its items; `active` names the selected item, so
 * it moves when that changes. Where it first shows it is simply there.
 */
export function SlidingHighlight({
  within,
  active,
  className = "",
}: {
  within: RefObject<HTMLElement | null>;
  active: string | undefined;
  className?: string;
}) {
  const highlight = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const container = within.current;
    const mark = highlight.current;
    if (container === null || mark === null) return;
    let frame = 0;
    let watched: HTMLElement | null = null;
    // The items move as the window or the list resizes; a target measured late (still zero-sized at
    // first place) is watched too, so the highlight appears once it can.
    let observer: ResizeObserver;
    const place = () => {
      const target = container.querySelector<HTMLElement>("[data-highlight-active]");
      if (watched !== null && watched !== target) {
        observer.unobserve(watched);
        watched = null;
      }
      if (target !== null && watched !== target) {
        observer.observe(target);
        watched = target;
      }
      const measurable = target !== null && target.offsetWidth > 0 && target.offsetHeight > 0;
      if (!measurable) {
        mark.style.opacity = "0";
        if (frame !== 0) {
          cancelAnimationFrame(frame);
          frame = 0;
        }
        return;
      }
      mark.style.translate = `${target.offsetLeft}px ${target.offsetTop}px`;
      mark.style.width = `${target.offsetWidth}px`;
      mark.style.height = `${target.offsetHeight}px`;
      mark.style.opacity = "1";
      // Only once it has been placed: from its first place, it would slide in from the corner.
      if (!mark.hasAttribute("data-placed") && frame === 0)
        frame = requestAnimationFrame(() => {
          frame = 0;
          mark.setAttribute("data-placed", "");
        });
    };
    observer = new ResizeObserver(place);
    place();
    observer.observe(container);
    return () => {
      observer.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [active, within]);
  return (
    <span
      ref={highlight}
      aria-hidden
      className={`pointer-events-none absolute top-0 left-0 -z-10 opacity-0 data-placed:transition-[translate,width,height,opacity] data-placed:duration-200 data-placed:ease-out-soft ${className}`}
    />
  );
}
