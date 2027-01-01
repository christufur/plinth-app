// dragging songs out of a table. Pointer events, not HTML5 drag-and-drop: Tauri's file-drop handling
// (dragDropEnabled) swallows HTML5 drag events in the webview; see reorder.ts
import { addTracks, setFavorites, FAVORITES } from "$lib/playlists.svelte";
import { insertInContext, insertInQueue, addToQueue, player } from "$lib/player.svelte";
import { go } from "$lib/nav.svelte";
import { isApplePlaylistId } from "$lib/apple";
import { autoScroll, scrollerOf } from "$lib/autoscroll";

// the data-drop value of a playlist row or tile
export function dropFor(p: { id: string; readonly?: boolean; rules?: unknown }): string {
  if (p.readonly || isApplePlaylistId(p.id)) return "no:Read only";
  return p.rules ? "no:Smart playlist" : `playlist:${p.id}`;
}

// how far the pointer moves before a press is a drag and no longer a click
const SLOP = 5;
// hovering the Playlists row this long opens the page, so its tiles can be dropped on
const SPRING = 600;

type Spot = { el: Element; cls: string; note: string; drop?: (paths: string[]) => void };

function spotAt(x: number, y: number): Spot | null {
  const hit = document.elementFromPoint(x, y);
  const el = hit?.closest<HTMLElement>("[data-drop]");
  if (!hit || !el) return null;
  const [kind, ...rest] = el.dataset.drop!.split(":");
  const arg = rest.join(":");
  if (kind === "no") return { el, cls: "drop-no", note: arg };
  if (kind === "playlist")
    return { el, cls: "drop-over", note: "", drop: (p) => (arg === FAVORITES ? setFavorites(p, true) : addTracks(arg, p)) };
  if (kind === "open") return { el, cls: "drop-over", note: "" };
  // Up next: above or below the row under the pointer
  const row = hit.closest<HTMLElement>("[data-at]");
  const at = row?.dataset.at;
  if (at === "past") return null;
  if (at === "now") return { el: row!, cls: "drop-after", note: "", drop: (p) => insertInQueue(0, p) };
  if (!row || !at) return { el, cls: "drop-over", note: "", drop: addToQueue };
  const [list, k] = at.split(":");
  const box = row.getBoundingClientRect();
  const after = y > box.top + box.height / 2;
  const i = Number(k) + (after ? 1 : 0);
  return {
    el: row,
    cls: after ? "drop-after" : "drop-before",
    note: "",
    drop: (p) => (list === "q" ? insertInQueue(Math.min(i, player.queue.length), p) : insertInContext(i, p)),
  };
}

// call on pointerdown; `paths` is asked for only once the pointer has moved far enough
export function dragSongs(down: PointerEvent, paths: () => string[]) {
  let songs: string[] | null = null;
  let ghost: HTMLElement | null = null;
  let spot: Spot | null = null;
  let spring: ReturnType<typeof setTimeout> | undefined;
  const stop = new AbortController();
  const on = { signal: stop.signal, capture: true };
  let x = 0;
  let y = 0;
  let box: HTMLElement | null = null;
  const auto = autoScroll(() => over(spotAt(x, y)));

  function over(next: Spot | null) {
    if (next?.el === spot?.el && next?.cls === spot?.cls) {
      spot = next;
      return;
    }
    spot?.el.classList.remove(spot.cls);
    next?.el.classList.add(next.cls);
    clearTimeout(spring);
    const page = next?.el.getAttribute("data-drop");
    if (page === "open:playlists") spring = setTimeout(() => go("playlists"), SPRING);
    spot = next;
  }

  function end() {
    stop.abort();
    auto.stop();
    over(null);
    ghost?.remove();
    document.documentElement.classList.remove("dragging", "drag-no");
  }

  // the release still fires a click on the row the drag began on
  function swallowClick() {
    const done = new AbortController();
    window.addEventListener("click", (e) => e.stopPropagation(), { capture: true, signal: done.signal });
    setTimeout(() => done.abort());
  }

  window.addEventListener(
    "pointermove",
    (e) => {
      // the button was let go outside the window
      if (!(e.buttons & 1)) return end();
      if (!songs) {
        if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < SLOP) return;
        songs = paths();
        ghost = document.body.appendChild(document.createElement("div"));
        ghost.className = "drag-ghost";
        ghost.setAttribute("role", "status");
        document.documentElement.classList.add("dragging");
      }
      x = e.clientX;
      y = e.clientY;
      over(spotAt(x, y));
      // past an edge the pointer is over something else, so the last list stays the one that moves
      const here = scrollerOf(document.elementFromPoint(x, y));
      const r = box?.getBoundingClientRect();
      box = here ?? (box?.isConnected && x >= r!.left && x <= r!.right ? box : null);
      auto.move(box, y);
      const count = `${songs.length} ${songs.length === 1 ? "song" : "songs"}`;
      const text = spot?.note ? `${count} · ${spot.note}` : count;
      if (ghost!.textContent !== text) ghost!.textContent = text;
      ghost!.style.transform = `translate(${e.clientX + 14}px, ${e.clientY + 10}px)`;
      document.documentElement.classList.toggle("drag-no", spot?.cls === "drop-no");
    },
    on,
  );
  window.addEventListener(
    "pointerup",
    (e) => {
      if (songs) {
        swallowClick();
        spotAt(e.clientX, e.clientY)?.drop?.(songs);
      }
      end();
    },
    on,
  );
  window.addEventListener("pointercancel", end, on);
  window.addEventListener("blur", end, { signal: stop.signal });
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || !songs) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      swallowClick();
      end();
    },
    on,
  );
}
