// where the app is, and the way back: the shell (sidebar, top bar, pages) reads `nav` and moves
// through these functions only, so every step lands in the history
import { tick } from "svelte";
import { albumKey, artistOf, genreOf, library } from "$lib/library.svelte";
import { FAVORITES, allPlaylists } from "$lib/playlists.svelte";
import { inSource, isApple, listInSource, type Source } from "$lib/source";
import { cut, morph } from "$lib/motion";
import { push, setScroll, start, step, type Nav, type Place } from "$lib/nav";

export type NavView =
  | "home"
  | "discover"
  | "added"
  | "favorites"
  | "albums"
  | "artists"
  | "genres"
  | "tracks"
  | "recents"
  | "listening"
  | "playlists"
  | "settings";

const home: Place<NavView> = { view: "home", sel: null, query: "", scroll: 0 };

export const nav = $state({
  view: home.view,
  sel: home.sel,
  query: "",
  // Now Playing lies over the page, so it is not a step of its own: back closes it
  nowPlaying: false,
});

export type Panel = "lyrics" | "queue";
const savedSource = localStorage.getItem("source");
const savedPanel = localStorage.getItem("panel");

// the shell's saved choices: which music is shown, and what lies beside the page
export const shell = $state({
  source: (savedSource === "apple" || savedSource === "files" ? savedSource : "all") as Source,
  panel: (savedPanel === "lyrics" || savedPanel === "queue" ? savedPanel : null) as Panel | null,
});

function keep(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // the choice still holds for this run
  }
}
export function setSource(source: Source) {
  shell.source = source;
  keep("source", source);
}
export function setPanel(panel: Panel | null) {
  shell.panel = panel;
  keep("panel", panel ?? "");
}
// the switch counts only with songs of both kinds; without it a saved choice must not hide anything
let both = $derived(library.tracks.some((t) => isApple(t.path)) && library.tracks.some((t) => !isApple(t.path)));
export const bothSources = () => both;
// the source in force: every page, list and search follows it
export const sourceNow = (): Source => (both ? shell.source : "all");
let trail = $state.raw<Nav<NavView>>(start(home));

// the element that scrolls the page
let scroller: HTMLElement | null = null;
export function scroll(el: HTMLElement) {
  scroller = el;
  return () => (scroller = null);
}

// pages just put on screen that do not have their scroll place back yet
let restoring = 0;

const save = () => {
  // Now Playing borrows the scroller, so its offset is not the page's
  if (scroller && !nav.nowPlaying && !restoring) trail = setScroll(trail, scroller.scrollTop);
};
async function restore() {
  const { scroll } = trail.list[trail.at];
  restoring++;
  await tick();
  restoring--;
  if (scroller) scroller.scrollTop = scroll;
}

// the mark of a page's own cover, shared by its tile and its header
const coverKey = (sel: Place["sel"]) => (sel ? `${sel.kind === "albums" ? "album" : sel.kind}:${sel.v}` : null);

function visit(view: NavView, sel: Place["sel"] = null, query = "") {
  cut();
  // under Now Playing no tile is in sight
  morph(nav.nowPlaying ? null : coverKey(sel), 260, () => {
    save();
    nav.nowPlaying = false;
    Object.assign(nav, { view, sel, query });
    const next = push(trail, { view, sel, query, scroll: 0 });
    if (next !== trail) trail = next;
    return restore();
  });
}

export const go = (view: NavView) => visit(view);
export const drill = (kind: "artists" | "albums" | "genres", v: string) => visit(kind, { kind, v });
// Favorites has a page of its own, also before its playlist exists
export const openPlaylist = (id: string) =>
  id === FAVORITES ? visit("favorites") : visit("playlists", { kind: "playlist", v: id });
// moves the selection inside the page on screen: no new history step, and back returns to what was selected
export function reselect(sel: NonNullable<Place["sel"]>) {
  trail = { at: trail.at, list: trail.list.with(trail.at, { ...trail.list[trail.at], sel }) };
  nav.sel = sel;
}
// typing in the search field
export const search = (query: string) => visit("tracks", null, query);

export function showNowPlaying(on: boolean) {
  cut();
  if (on === nav.nowPlaying) return;
  morph("now", on ? 260 : 200, () => {
    if (on) save();
    nav.nowPlaying = on;
    if (!on) return restore();
  });
}

let names = $derived.by(() => {
  const lib = inSource(library.tracks, sourceNow());
  return {
    albums: new Set(lib.map(albumKey)),
    artists: new Set(lib.map(artistOf)),
    genres: new Set(lib.map(genreOf)),
  };
});
// a deleted playlist, or an album, artist or genre that left the library or is hidden by the source, is skipped
const exists = ({ sel }: Place) =>
  !sel || (sel.kind === "playlist" ? allPlaylists().some((p) => p.id === sel.v && listInSource(p, sourceNow())) : names[sel.kind].has(sel.v));

export const canBack = () => nav.nowPlaying || !!step(trail, -1, exists);
export const canForward = () => !nav.nowPlaying && !!step(trail, 1, exists);

function move(dir: -1 | 1) {
  save();
  const next = step(trail, dir, exists);
  if (!next) return;
  const { view, sel, query } = next.list[next.at];
  // back takes the cover of the page it leaves, forward that of the page it enters
  const key = coverKey(dir < 0 ? (nav.sel ?? sel) : (sel ?? nav.sel));
  morph(key, dir < 0 ? 200 : 260, () => {
    trail = next;
    Object.assign(nav, { view, sel, query });
    return restore();
  });
}
export function back() {
  cut();
  if (nav.nowPlaying) showNowPlaying(false);
  else move(-1);
}
export function forward() {
  cut();
  if (!nav.nowPlaying) move(1);
}
