// pure queue helpers: no runes, so `bun test` can import them

// Fisher-Yates on the items after index `at`; items up to `at` keep their place
export function shuffleAfter<T>(items: T[], at: number, rand = Math.random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > at + 1; i--) {
    const j = at + 1 + Math.floor(rand() * (i - at));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// shuffle mode order: the item at `at` first, then all the others (before and after it) in random order,
// so turning shuffle on at the last track still plays the rest of the list
export function shuffleFrom<T>(items: T[], at: number, rand = Math.random): T[] {
  if (at < 0) return shuffleAfter(items, -1, rand);
  return shuffleAfter([items[at], ...items.slice(0, at), ...items.slice(at + 1)], 0, rand);
}

// move one item; `at` (the playing index) follows so the same track stays current
export function moveItem<T>(items: T[], at: number, from: number, to: number): [T[], number] {
  const out = [...items];
  out.splice(to, 0, ...out.splice(from, 1));
  if (from === at) at = to;
  else if (from < at && to >= at) at--;
  else if (from > at && to <= at) at++;
  return [out, at];
}

// a place in what comes next: an item of the hand-made queue, or an absolute index of the list
export type Slot = { list: "queue" | "context"; i: number };

// moves one upcoming song within or between the two; `to.i` counts the places as they are before the move,
// and the song lands in front of the one now there. The arrays are new: a playlist or album stays as it was
export function moveBetween<T>({ context, queue }: { context: T[]; queue: T[] }, from: Slot, to: Slot) {
  const lists = { queue: [...queue], context: [...context] };
  const [item] = lists[from.list].splice(from.i, 1);
  lists[to.list].splice(from.list === to.list && from.i < to.i ? to.i - 1 : to.i, 0, item);
  return lists;
}

// where a song sits among what comes next, when the audio thread began it just before the lists changed:
// the next song of the list, an item of the queue, or null when it is in neither place
export function findAhead<T>(
  { context, at, queue }: { context: T[]; at: number; queue: T[] },
  path: T,
  step: string,
): { list: number } | { queue: number } | null {
  if (step === "list" && context[at + 1] === path) return { list: at + 1 };
  const k = step === "queue" ? queue.indexOf(path) : -1;
  return k >= 0 ? { queue: k } : null;
}

// where the lists stand after going back from `current` to `path`, the last track in history:
// a queued track returns to the queue and a list track stays ahead, so next plays it again
export function stepBack<T>(
  { context, at, queue, fromQueue }: { context: T[]; at: number; queue: T[]; fromQueue: boolean },
  current: T,
  path: T,
) {
  const q = fromQueue ? [current, ...queue] : queue;
  const a = fromQueue ? at : at - 1;
  return { at: a, queue: q, fromQueue: path !== context[a] };
}

export const fmt = (s: number) =>
  `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

// what plays next; `ended` means the track ran out, so repeat one only applies there, not to the next button
export function nextStep(queued: number, left: number, repeat: "off" | "all" | "one", ended: boolean, hasList: boolean) {
  if (ended && repeat === "one") return "same";
  if (queued) return "queue";
  if (left) return "list";
  return repeat === "all" && hasList ? "wrap" : null;
}

// where previous goes: back through what played since the list was started, then up the list itself,
// then anything older. `started` is how much history there was when the list began
export function backStep(history: number, started: number, at: number, fromQueue: boolean) {
  if (history > started) return "history";
  if (fromQueue && at >= 0) return "current";
  if (!fromQueue && at > 0) return "list";
  return history ? "history" : null;
}

// the track that plays next, without moving anything: the path a gapless preload should decode, and
// how the lists reach it. Repeat one loops `track`, the one playing. `stop` = the sleep timer ends
// playback with this track, so nothing may be staged behind it
export function nextTrack(
  { context, at, queue, track }: { context: string[]; at: number; queue: string[]; track: string | null },
  repeat: "off" | "all" | "one",
  stop = false,
) {
  if (stop) return null;
  const step = nextStep(queue.length, Math.max(context.length - at - 1, 0), repeat, true, context.length > 0);
  if (step === "queue") return { step, path: queue[0] };
  if (step === "list") return { step, path: context[at + 1] };
  if (step === "wrap") return { step, path: context[0] };
  if (step === "same" && track) return { step, path: track };
  return null;
}

// takes the `n` songs put at `i` of `after` out of the list as it is now. Playback may have eaten songs
// from the front since (also some of these) and previous may have put others back, so the block is found
// by what follows it, from the end. Songs up to `keep` have played and stay. null: nothing to take back
export function takeBack<T>(now: T[], after: T[], i: number, n: number, keep = -1): T[] | null {
  for (let j = 0; j < n; j++) {
    const len = after.length - i - j;
    search: for (let p = now.length - len; p >= 0; p--) {
      for (let k = 0; k < len; k++) if (now[p + k] !== after[i + j + k]) continue search;
      const from = Math.max(p, keep + 1);
      const to = p + n - j;
      return from < to ? [...now.slice(0, from), ...now.slice(to)] : null;
    }
  }
  return null;
}

export const songs = (n: number) => (n === 1 ? "1 song" : `${n} songs`);

// previous moves up the list: queued tracks stepped back over (`returned`, at the front of the queue)
// join the list where they played, so going forward again keeps the order they were heard in
export function stepUp<T>({ context, at, queue }: { context: T[]; at: number; queue: T[] }, returned: number) {
  return {
    context: [...context.slice(0, at + 1), ...queue.slice(0, returned), ...context.slice(at + 1)],
    at: at - 1,
    queue: queue.slice(returned),
  };
}

type SourceTrack = { path: string; album: string | null; artist: string | null; album_artist: string | null };

// what the playing list is called, worked out from its songs; null when they share no name
export function listName(
  context: readonly string[],
  trackOf: (path: string) => SourceTrack | undefined,
  playlists: readonly { name: string; tracks: readonly string[] }[],
): string | null {
  if (context.length < 2) return null;
  const set = new Set(context);
  const list = playlists.find((p) => p.tracks.length === context.length && p.tracks.every((t) => set.has(t)));
  if (list) return list.name;
  const first = trackOf(context[0]);
  if (!first) return null;
  const all = (same: (t: SourceTrack) => boolean) =>
    context.every((p) => {
      const t = trackOf(p);
      return !!t && same(t);
    });
  const by = (t: SourceTrack) => t.album_artist ?? t.artist;
  if (first.album && all((t) => t.album === first.album && by(t) === by(first))) return first.album;
  const artist = by(first);
  return artist && all((t) => by(t) === artist) ? artist : null;
}
