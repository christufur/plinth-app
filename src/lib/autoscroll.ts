// while something is dragged near the top or bottom edge of a list, the list moves

// pixels per frame: 0 in the middle, growing to `max` at the edge and beyond it
export function edgeSpeed(y: number, top: number, bottom: number, zone = 56, max = 16): number {
  // a short box keeps a calm middle
  const z = Math.min(zone, (bottom - top) / 4);
  if (z <= 0) return 0;
  if (y < top + z) return -Math.ceil(max * Math.min(1, (top + z - y) / z));
  if (y > bottom - z) return Math.ceil(max * Math.min(1, (y - bottom + z) / z));
  return 0;
}

// the nearest box around `el` that scrolls up and down
export function scrollerOf(el: Element | null): HTMLElement | null {
  for (let e = el as HTMLElement | null; e; e = e.parentElement) {
    if (e.scrollHeight > e.clientHeight && /auto|scroll/.test(getComputedStyle(e).overflowY)) return e;
  }
  return null;
}

// `onscroll` runs after each step, since no pointer event tells the drag that the rows moved
export function autoScroll(onscroll: () => void) {
  let box: HTMLElement | null = null;
  let y = 0;
  let frame = 0;
  function step() {
    frame = 0;
    if (!box) return;
    const r = box.getBoundingClientRect();
    const v = edgeSpeed(y, r.top, r.bottom);
    const was = box.scrollTop;
    if (v) box.scrollTop += v;
    if (box.scrollTop === was) return;
    onscroll();
    frame = requestAnimationFrame(step);
  }
  return {
    move(next: HTMLElement | null, pointerY: number) {
      box = next;
      y = pointerY;
      frame ||= requestAnimationFrame(step);
    },
    stop() {
      cancelAnimationFrame(frame);
      frame = 0;
      box = null;
    },
  };
}
