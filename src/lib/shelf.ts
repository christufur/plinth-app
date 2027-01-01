// a sideways shelf fades at the edges that hide more, instead of a hard cut
export function edges(el: HTMLElement) {
  const set = () => {
    el.style.setProperty("--fade-l", el.scrollLeft > 1 ? "40px" : "0px");
    el.style.setProperty("--fade-r", el.scrollLeft + el.clientWidth < el.scrollWidth - 1 ? "40px" : "0px");
  };
  const size = new ResizeObserver(set);
  size.observe(el);
  el.addEventListener("scroll", set, { passive: true });
  return () => {
    size.disconnect();
    el.removeEventListener("scroll", set);
  };
}
