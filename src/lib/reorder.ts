import type { Action } from "svelte/action";
import { autoScroll, scrollerOf } from "$lib/autoscroll";

type Params = {
  index: number;
  count: number;
  onmove: (from: number, to: number) => void;
  // set = the row can also be dropped on another list: `target` is the [data-at] or [data-before] under it
  onto?: (target: HTMLElement, after: boolean) => void;
  // Alt+↑/↓ past the first or last row
  onedge?: (dir: -1 | 1) => void;
  ondrag?: (on: boolean) => void;
};

// how far the pointer moves before a press on the handle is a drag
const SLOP = 4;

// ≡ handle on a [data-item] row. Pointer events, not HTML5 drag-and-drop: Tauri's
// file-drop handling can swallow HTML5 drag events in the webview. Alt+↑/↓ from the keyboard.
export const reorder: Action<HTMLElement, Params> = (handle, params) => {
  let p = params;

  function move(to: number) {
    if (to === p.index) return;
    const list = handle.closest("[data-item]")?.parentElement;
    p.onmove(p.index, to);
    // rows are keyed by index, so focus would stay on the old slot; follow the moved item
    requestAnimationFrame(() =>
      // by the number it carries, not its place: a long list only renders the rows near the screen
      (list?.querySelector<HTMLElement>(`[data-item="${to}"]`) ?? list?.querySelectorAll<HTMLElement>("[data-item]")[to])
        ?.querySelector<HTMLElement>(".handle")
        ?.focus(),
    );
  }

  // The drag listens on the window and keeps its own numbers: a long list that scrolls under the drag
  // takes the dragged row out of the page, and the drag must go on
  function down(e: PointerEvent) {
    const item = handle.closest<HTMLElement>("[data-item]");
    if (!item || e.button !== 0) return;
    handle.setPointerCapture(e.pointerId);
    const list = item.parentElement!;
    const box = scrollerOf(item);
    const from = p;
    const height = item.offsetHeight;
    const startY = e.clientY;
    const startTop = item.getBoundingClientRect().top;
    const startScroll = box?.scrollTop ?? 0;
    let x = e.clientX;
    let y = e.clientY;
    let moved = false;
    let offset = 0;
    let mark: { el: HTMLElement; after: boolean } | null = null;
    const stop = new AbortController();
    const auto = autoScroll(update);

    // the place in this list the row would take
    const place = () =>
      Math.max(0, Math.min(from.count - 1, from.index + Math.round((y - startY + (box?.scrollTop ?? 0) - startScroll) / height)));

    function point(el: HTMLElement | null, after = false) {
      mark?.el.classList.remove("drop-before", "drop-after");
      mark = el ? { el, after } : null;
      el?.classList.add(after ? "drop-after" : "drop-before");
    }
    function update() {
      if (item!.isConnected) {
        // the row may have been pushed by a scroll or by a drop slot opening above it
        const shift = item!.getBoundingClientRect().top - offset - startTop;
        offset = y - startY - shift;
        item!.style.transform = `translateY(${offset}px)`;
      }
      if (from.onto) {
        const target = document
          .elementsFromPoint(x, y)
          .map((el) => el.closest<HTMLElement>("[data-at], [data-before]"))
          .find((el) => el && el !== item && el.dataset.at !== "past");
        if (!target) return point(null);
        const r = target.getBoundingClientRect();
        point(target, !target.dataset.before && target.dataset.at !== "now" && y > r.top + r.height / 2);
      } else if (!item!.isConnected) {
        const to = place();
        point(list.querySelector<HTMLElement>(`[data-item="${to}"]`), to > from.index);
      }
    }
    function end() {
      stop.abort();
      auto.stop();
      point(null);
      item!.style.transform = item!.style.zIndex = item!.style.opacity = "";
      if (moved) from.ondrag?.(false);
    }

    const on = { signal: stop.signal };
    window.addEventListener(
      "pointermove",
      (e) => {
        if (!(e.buttons & 1)) return end();
        x = e.clientX;
        y = e.clientY;
        if (!moved) {
          if (Math.abs(y - startY) < SLOP) return;
          moved = true;
          item.style.zIndex = "2";
          item.style.opacity = "0.85";
          from.ondrag?.(true);
        }
        update();
        auto.move(box, y);
      },
      on,
    );
    window.addEventListener(
      "pointerup",
      () => {
        const target = mark;
        const to = place();
        const done = moved && list.isConnected;
        end();
        if (!done) return;
        if (!from.onto) move(to);
        else if (target) from.onto(target.el, target.after);
      },
      on,
    );
    window.addEventListener("pointercancel", end, on);
    window.addEventListener("blur", end, on);
  }
  function key(e: KeyboardEvent) {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    // the arrows are seek/volume keys at window level
    e.stopPropagation();
    const dir = e.key === "ArrowUp" ? -1 : 1;
    const to = p.index + dir;
    if (to >= 0 && to < p.count) move(to);
    else p.onedge?.(dir);
  }

  handle.addEventListener("pointerdown", down);
  handle.addEventListener("keydown", key);
  return {
    update: (n) => {
      p = n;
    },
    destroy: () => {
      handle.removeEventListener("pointerdown", down);
      handle.removeEventListener("keydown", key);
    },
  };
};
