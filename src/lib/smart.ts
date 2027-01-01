// Pure smart-playlist rules: no runes, so `bun test` can import them
import type { Track } from "./library.svelte";

export const FIELDS = ["title", "artist", "album", "year", "added", "duration", "favorite", "plays", "last played"] as const;
export const TEXT_OPS = ["contains", "is", "is not", "starts with"] as const;
export const NUM_OPS = ["is", "at least", "at most", "between"] as const;
export const ADDED_OPS = ["in the last", "before", "after"] as const;
export const SORTS = ["title", "artist", "album", "year", "added", "duration", "plays", "last played"] as const;

export type Field = (typeof FIELDS)[number];
export type TextOp = (typeof TEXT_OPS)[number];
export type NumOp = (typeof NUM_OPS)[number];
export type AddedOp = (typeof ADDED_OPS)[number];
export type Sort = (typeof SORTS)[number];

// one row of the rule editor. Numbers stay text here: "between" carries two values, and a half-typed
// box is no error, it just filters nothing yet
export type Rule = { field: Field; op: TextOp | NumOp | AddedOp; value: string; upper?: string };

export type SmartRules = {
  match: "all" | "any";
  rules: Rule[];
  // the first this many tracks, after sorting
  limit?: number;
  // library order when unset
  sort?: Sort;
};

export const isNumField = (f: Field) => f === "year" || f === "duration" || f === "plays";
export const isDateField = (f: Field) => f === "added" || f === "last played";

export type PlayLookup = {
  counts: ReadonlyMap<string, number>;
  lastPlayed: ReadonlyMap<string, number>;
};

// what "+ Add rule" starts from: a field with its usual operator and an empty box
export function newRule(field: Field = "artist"): Rule {
  const op = isDateField(field) ? "in the last" : field === "favorite" ? "is" : isNumField(field) ? "at least" : "contains";
  return { field, op, value: "" };
}

// the texts a field is matched against; an artist rule reads the album artist too, so a compilation
// track still answers to the name on its cover
const texts = (t: Track, field: Field) =>
  field === "artist" ? [t.artist, t.album_artist] : field === "album" ? [t.album] : field === "title" ? [t.title] : [];

// a track without the tag has no number to compare; secs 0 is a file whose length could not be read.
// never-played songs count as 0 plays
const numberAt = (t: Track, field: Field, plays: PlayLookup | undefined) =>
  field === "year" ? t.year : field === "plays" ? (plays?.counts.get(t.path) ?? 0) : t.secs > 0 ? t.secs : null;

const num = (s: string | undefined) => {
  const n = Number.parseInt(s ?? "", 10);
  return Number.isFinite(n) ? n : null;
};

// a YYYY-MM-DD box as the unix second the day starts at; a blank or half-typed date filters nothing
const dayStart = (s: string | undefined) => {
  const d = Date.parse(`${s ?? ""}T00:00:00`);
  return Number.isFinite(d) ? Math.floor(d / 1000) : null;
};

// added 0 is a file whose date the backend could not read: it is in no added range.
// never-played songs are in no last-played range
function matchesDate(at: number, rule: Rule, now: number): boolean {
  if (!at) return false;
  if (rule.op === "in the last") {
    const days = num(rule.value);
    // an empty box filters nothing yet
    return days === null || at >= now - days * 86_400;
  }
  const day = dayStart(rule.value);
  if (day === null) return true;
  // "after" is from the start of that day, "before" up to it, so the day named is on its own side
  return rule.op === "after" ? at >= day : at < day;
}

function matches(
  t: Track,
  rule: Rule,
  favorites: ReadonlySet<string> | undefined,
  now: number,
  plays: PlayLookup | undefined,
): boolean {
  if (rule.field === "favorite") {
    const fav = !!favorites?.has(t.path);
    return rule.op === "is not" ? !fav : fav;
  }
  if (rule.field === "added") return matchesDate(t.added, rule, now);
  if (rule.field === "last played") return matchesDate(plays?.lastPlayed.get(t.path) ?? 0, rule, now);
  if (isNumField(rule.field)) {
    const at = numberAt(t, rule.field, plays);
    // a missing year is in no year range
    if (at === null) return false;
    const lo = num(rule.value);
    // an empty box filters nothing yet
    if (lo === null) return true;
    if (rule.op === "is") return at === lo;
    if (rule.op === "at least") return at >= lo;
    if (rule.op === "at most") return at <= lo;
    const hi = num(rule.upper);
    // "between" with only the first box filled reads as "at least"
    if (hi === null) return at >= lo;
    return at >= Math.min(lo, hi) && at <= Math.max(lo, hi);
  }
  const needle = rule.value.trim().toLowerCase();
  if (!needle) return true;
  const vals = texts(t, rule.field)
    .filter((v): v is string => !!v)
    .map((v) => v.toLowerCase());
  if (rule.op === "contains") return vals.some((v) => v.includes(needle));
  if (rule.op === "starts with") return vals.some((v) => v.startsWith(needle));
  if (rule.op === "is not") return !vals.some((v) => v === needle);
  // "is"
  return vals.some((v) => v === needle);
}

// "added" and "last played" read backwards: newest first is the only useful order, so the dates
// are negated and the plain ascending compare below puts the latest on top. Most plays first too.
const newestFirst = (t: Track) => (t.added ? -t.added : null);

// what a sort orders by; untagged values return null and go last
function keyOf(by: Sort, plays: PlayLookup | undefined): (t: Track) => string | number | null {
  if (by === "title") return (t) => t.title.toLowerCase();
  if (by === "artist") return (t) => (t.album_artist ?? t.artist ?? "").toLowerCase();
  if (by === "album") return (t) => (t.album ?? "").toLowerCase();
  if (by === "year") return (t) => t.year;
  if (by === "added") return newestFirst;
  if (by === "plays") return (t) => -(plays?.counts.get(t.path) ?? 0);
  if (by === "last played") {
    return (t) => {
      const at = plays?.lastPlayed.get(t.path);
      return at ? -at : null;
    };
  }
  // a length that could not be read sorts with the untagged
  return (t) => (t.secs > 0 ? t.secs : null);
}

function compare(key: (t: Track) => string | number | null, a: Track, b: Track) {
  const x = key(a);
  const y = key(b);
  if (x === y) return 0;
  // untagged last, either direction
  if (x === null || x === "") return 1;
  if (y === null || y === "") return -1;
  return typeof x === "string" ? x.localeCompare(y as string) : x - (y as number);
}

// the tracks a smart playlist holds right now: the rules run over the library, so it follows rescans
// and tag edits by itself. No rules (or a blank row) filters nothing out. `now` (unix seconds) is a
// parameter so "in the last" reads the same in a test as it does in the app
export function smartTracks(
  rules: SmartRules | undefined,
  tracks: Track[],
  favorites?: ReadonlySet<string>,
  now = Math.floor(Date.now() / 1000),
  plays?: PlayLookup,
): Track[] {
  if (!rules) return [...tracks];
  const kept = rules.rules.length
    ? tracks.filter((t) =>
        rules.match === "any"
          ? rules.rules.some((r) => matches(t, r, favorites, now, plays))
          : rules.rules.every((r) => matches(t, r, favorites, now, plays)),
      )
    : [...tracks];
  const by = rules.sort;
  const sorted = by ? kept.sort((a, b) => compare(keyOf(by, plays), a, b)) : kept;
  return rules.limit && rules.limit > 0 ? sorted.slice(0, rules.limit) : sorted;
}
