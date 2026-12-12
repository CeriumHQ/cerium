import { useEffect, useRef, useState, type ReactNode } from "react";

type IntersectionHandler = (entry: IntersectionObserverEntry) => void;
type ResizeHandler = (entry: ResizeObserverEntry) => void;

const nearHandlers = new WeakMap<Element, IntersectionHandler>();
let nearObserver: IntersectionObserver | undefined;
const getNearObserver = () => {
  if (nearObserver === undefined) {
    nearObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) nearHandlers.get(entry.target)?.(entry);
      },
      { rootMargin: "1000px", scrollMargin: "1000px" },
    );
  }
  return nearObserver;
};

const visibleHandlers = new WeakMap<Element, IntersectionHandler>();
let visibleObserver: IntersectionObserver | undefined;
const getVisibleObserver = () => {
  if (visibleObserver === undefined) {
    visibleObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) visibleHandlers.get(entry.target)?.(entry);
    });
  }
  return visibleObserver;
};

const resizeHandlers = new WeakMap<Element, ResizeHandler>();
let resizeObserver: ResizeObserver | undefined;
const getResizeObserver = () => {
  if (resizeObserver === undefined) {
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) resizeHandlers.get(entry.target)?.(entry);
    });
  }
  return resizeObserver;
};

/** Keep only nearby rows mounted. Remember real wrapped heights when a chunk leaves view. */
export function VisibleChunk({
  height,
  children,
}: {
  height: number;
  children: (visible: boolean) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const measuredRef = useRef<number>(undefined);
  const [near, setNear] = useState(false);
  const [visible, setVisible] = useState(false);
  const [placeholderHeight, setPlaceholderHeight] = useState<number>();
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = getNearObserver();
    nearHandlers.set(element, (entry) => {
      if (!entry.isIntersecting) setVisible(false);
      const selection = document.getSelection();
      const selected =
        selection &&
        !selection.isCollapsed &&
        selection.rangeCount > 0 &&
        selection.getRangeAt(0).intersectsNode(element);
      const nextNear = entry.isIntersecting || element.contains(document.activeElement) || Boolean(selected);
      if (!nextNear && measuredRef.current !== undefined) {
        setPlaceholderHeight(measuredRef.current);
      }
      setNear(nextNear);
    });
    observer.observe(element);
    return () => {
      nearHandlers.delete(element);
      observer.unobserve(element);
    };
  }, []);
  useEffect(() => {
    const element = box.current;
    if (!near || !element) return;
    const rObserver = getResizeObserver();
    const vObserver = getVisibleObserver();
    // Keep measured height in a ref while mounted; commit to placeholder state only when leaving `near`.
    resizeHandlers.set(element, (entry) => {
      const boxHeight = entry.borderBoxSize?.[0]?.blockSize;
      measuredRef.current =
        boxHeight !== undefined && boxHeight > 0 ? boxHeight : element.getBoundingClientRect().height;
    });
    visibleHandlers.set(element, (entry) => setVisible(entry.isIntersecting));
    rObserver.observe(element);
    vObserver.observe(element);
    return () => {
      resizeHandlers.delete(element);
      visibleHandlers.delete(element);
      rObserver.unobserve(element);
      vObserver.unobserve(element);
    };
  }, [near]);
  return (
    <div ref={box} style={near ? undefined : { height: placeholderHeight ?? height }}>
      {near ? children(visible) : null}
    </div>
  );
}
