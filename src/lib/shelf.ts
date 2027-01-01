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

// the same for a column that scrolls, whose own size may stay while its rows change
export function edgesY(el: HTMLElement) {
  const set = () => {
    el.style.setProperty("--fade-t", el.scrollTop > 1 ? "20px" : "0px");
    el.style.setProperty("--fade-b", el.scrollTop + el.clientHeight < el.scrollHeight - 1 ? "20px" : "0px");
  };
  const size = new ResizeObserver(set);
  size.observe(el);
  const rows = new MutationObserver(set);
  rows.observe(el, { childList: true, subtree: true });
  el.addEventListener("scroll", set, { passive: true });
  return () => {
    size.disconnect();
    rows.disconnect();
    el.removeEventListener("scroll", set);
  };
}
