// small motion, transform and opacity only; none with prefers-reduced-motion
import { cubicOut } from "svelte/easing";

export const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function slide(_: Element, { x = 0, y = 0, duration = 180 }: { x?: number; y?: number; duration?: number } = {}) {
  return {
    duration: calm() ? 0 : duration,
    easing: cubicOut,
    css: (t: number, u: number) => `opacity: ${t}; transform: translate(${u * x}px, ${u * y}px)`,
  };
}

// a short swell for a heart just turned on
export function pop(el: Element | null) {
  if (!el || calm()) return;
  el.animate([{ transform: "scale(0.6)" }, { transform: "scale(1.2)" }, { transform: "scale(1)" }], { duration: 200, easing: "ease-out" });
}
