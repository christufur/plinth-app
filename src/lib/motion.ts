// small motion, transform and opacity only; none with prefers-reduced-motion
import { flushSync, tick } from "svelte";
import { cubicOut } from "svelte/easing";

export const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function slide(_: Element, { x = 0, y = 0, duration = 180 }: { x?: number; y?: number; duration?: number } = {}) {
  return {
    duration: calm() ? 0 : duration,
    easing: cubicOut,
    // while a cover moves, the layer around it only fades
    css: (t: number, u: number) => `opacity: ${t}` + (running ? "" : `; transform: translate(${u * x}px, ${u * y}px)`),
  };
}

// a crossfade of two stacked pictures: the new one comes in, the old one stays whole under it until then
export const arrive = (_: Element, { duration = 200 } = {}) => ({ duration: calm() ? 0 : duration, css: (t: number) => `opacity: ${t}` });
export const linger = (_: Element, { duration = 200 } = {}) => ({ duration: calm() ? 0 : duration });

// stops the running cover move; a state change still waiting for its frame happens now
let running: (() => void) | null = null;
export const cut = () => running?.();

// the loaded cover marked `key` that is on screen: the first child of a [data-morph] element
function cover(key: string, not?: HTMLElement) {
  for (const el of document.querySelectorAll<HTMLElement>("[data-morph]")) {
    const art = el.firstElementChild as HTMLElement | null;
    if (el.dataset.morph !== key || !art || art === not || !art.querySelector("img") || art.querySelector(".placeholder")) continue;
    const r = art.getBoundingClientRect();
    const box = art.closest("main")?.getBoundingClientRect() ?? { top: 0, bottom: innerHeight };
    const mid = r.top + r.height / 2;
    if (r.width && mid > box.top && mid < box.bottom) return art;
  }
  return null;
}

// makes `change` while the cover marked `key` moves from its old place to its new one; without
// the API, a cover on screen, or with reduced motion, the change simply happens. `change` may return
// a promise for the page's scroll place, which decides where the cover lands
export function morph(key: string | null, ms: number, change: () => unknown) {
  cut();
  const from = key && typeof document.startViewTransition === "function" && !calm() ? cover(key) : null;
  if (!key || !from) return void change();
  const root = document.documentElement;
  let to: HTMLElement | null = null;
  let done = false;
  const apply = () => {
    if (done) return;
    done = true;
    return change();
  };
  const stop = () => {
    try {
      apply();
      flushSync();
    } finally {
      transition.skipTransition();
      clear();
    }
  };
  const clear = () => {
    if (running !== stop) return;
    running = null;
    root.classList.remove("morphing", "grow");
    for (const el of [from, to]) {
      if (!el) continue;
      el.style.viewTransitionName = "";
      el.style.visibility = "";
    }
  };
  from.style.viewTransitionName = "cover";
  const width = from.getBoundingClientRect().width;
  root.classList.add("morphing");
  root.style.setProperty("--morph-ms", `${ms}ms`);
  running = stop;
  const transition = document.startViewTransition(async () => {
    const settled = apply();
    if (running !== stop) return;
    // the old picture is taken: what is left of it on the leaving layer must not show twice
    from.style.viewTransitionName = "";
    from.style.visibility = "hidden";
    await settled;
    await tick();
    // no scroll event fires while rendering waits, and a long grid draws its rows on that event
    document.querySelector("main")?.dispatchEvent(new Event("scroll"));
    await tick();
    const found = cover(key, from);
    if (running !== stop) return;
    if (!found) return stop();
    to = found;
    await Promise.all([...to.querySelectorAll("img")].map((img) => img.decode().catch(() => {})));
    if (running !== stop) return;
    to.style.viewTransitionName = "cover";
    // only the larger picture is drawn, so it stays sharp and nothing ghosts
    root.classList.toggle("grow", to.getBoundingClientRect().width > width);
    root.style.setProperty("--morph-radius", getComputedStyle(to).borderRadius);
  });
  transition.ready.catch(() => {});
  transition.finished.then(clear, clear);
}

// a short swell for a heart just turned on
export function pop(el: Element | null) {
  if (!el || calm()) return;
  el.animate([{ transform: "scale(0.6)" }, { transform: "scale(1.2)" }, { transform: "scale(1)" }], { duration: 200, easing: "ease-out" });
}

// one beat on a button whose list just got longer
export function pulse(el: Element | null) {
  if (!el || calm()) return;
  el.animate([{ transform: "scale(1)" }, { transform: "scale(1.2)" }, { transform: "scale(1)" }], { duration: 180, easing: "ease-out" });
}
