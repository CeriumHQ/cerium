/** Critically damped, as as-one's own springs are. */
const spring = (seconds: number, pace = 11) => 1 - (1 + pace * seconds) * Math.exp(-pace * seconds);

/**
 * A mark leaves where it stood in the list for where it now has a job. Where that is, is looked up on the way, since
 * the button it goes to is changing its width meanwhile. Gives back what ends it.
 */
export function fly(from: Element, row: HTMLElement, home: HTMLElement) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const copy = from.cloneNode(true) as HTMLElement;
  const width = from.getBoundingClientRect().width;
  copy.classList.add("flying");
  home.append(copy);
  row.dataset.coming = "";
  const began = performance.now();
  let frame = 0;
  const end = () => {
    cancelAnimationFrame(frame);
    copy.remove();
    delete row.dataset.coming;
  };
  const step = (now: number) => {
    const way = spring((now - began) / 1000);
    const to = row.querySelector(".logo");
    if (!to || way > 0.999) return end();
    const [a, b, under] = [
      from.getBoundingClientRect(),
      to.getBoundingClientRect(),
      home.getBoundingClientRect(),
    ];
    const go = (one: number, other: number) => one + (other - one) * way;
    copy.style.transform = `translate(${go(a.left, b.left) - under.left}px, ${go(a.top, b.top) - under.top}px) scale(${go(width, b.width) / width})`;
    frame = requestAnimationFrame(step);
  };
  step(began);
  return end;
}
