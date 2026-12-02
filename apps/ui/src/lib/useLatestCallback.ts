import { useInsertionEffect, useRef, useState } from "react";

/**
 * A function that keeps one identity across renders and always runs the latest `callback`. Unlike
 * `useEffectEvent`'s, it can go to event handlers and other components, as long as nothing calls it
 * during render.
 */
export function useLatestCallback<Args extends ReadonlyArray<unknown>, Result>(
  callback: (...args: Args) => Result,
): (...args: Args) => Result {
  const latest = useRef(callback);
  useInsertionEffect(() => {
    latest.current = callback;
  });
  const [stable] = useState(
    () =>
      (...args: Args) =>
        latest.current(...args),
  );
  return stable;
}
