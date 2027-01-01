// Pure helpers for lyrics following, FLIP motion, smoothing, timing shift, and playback error formatting.

export const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/** Active lyric line rests around 38% down the sheet height. */
export const ANCHOR_RATIO = 0.38;
export const AUTO_RESUME_MS = 4000;
export const TIMING_STEP = 0.25;
export const TIMING_LIMIT = 15;
export const MAX_SAVED_TIMINGS = 300;
export const TIMING_STORAGE_KEY = "plinth.lyrics.timing";
export const SIZE_STORAGE_KEY = "plinth.lyrics.size";

export type TextSize = "s" | "m" | "l";
export const TEXT_SIZE_SCALE: Record<TextSize, number> = { s: 0.85, m: 1, l: 1.18 };

export type Store = Pick<Storage, "getItem" | "setItem">;

/** Compute the scrollTop that places a line's center at `ratio` (default 38%) of the sheet height. */
export function anchorScrollTop(
  lineTop: number,
  lineHeight: number,
  containerHeight: number,
  ratio = ANCHOR_RATIO,
): number {
  return Math.max(0, lineTop - containerHeight * ratio + lineHeight / 2);
}

/** Compute the scrollTop that centers a lyric line vertically inside its scroll container. */
export function centeredScrollTop(lineTop: number, lineHeight: number, containerHeight: number): number {
  return anchorScrollTop(lineTop, lineHeight, containerHeight, 0.5);
}

/** Decide whether a scroll event came from the user rather than our own programmatic jump. */
export function isManualScroll(now: number, programmaticUntil: number): boolean {
  return now >= programmaticUntil;
}

/** Format a readable error message for a failed track path without inventing technical details. */
export function formatPlayError(path: string, title?: string | null): string {
  const name = title?.trim() || path.split(/[\\/]/).filter(Boolean).pop() || "this track";
  return `Couldn’t play ${name}`;
}

export type TimedSyllable = { time: number; end: number; text: string };
export type TimedWord = { time: number; end: number; text: string; parts?: TimedSyllable[] };
export type TimedLine = { time: number; end?: number; words?: TimedWord[] };

/** How far a word (or multi-syllable TTML/eLRC word) has been sung, in 0..1. */
export function wordFill(pos: number, time: number, end: number, parts?: TimedSyllable[]): number {
  if (parts && parts.length > 1) {
    if (pos <= parts[0].time) return 0;
    let total = 0;
    for (const p of parts) total += Math.max(1, p.text.length);
    let done = 0;
    for (const p of parts) {
      const len = Math.max(1, p.text.length);
      if (pos <= p.time) break;
      if (p.end <= p.time || pos >= p.end) {
        done += len;
      } else {
        done += len * ((pos - p.time) / (p.end - p.time));
        break;
      }
    }
    return Math.min(1, Math.max(0, done / total));
  }
  if (pos <= time) return 0;
  if (end <= time || pos >= end) return 1;
  return (pos - time) / (end - time);
}

/** Smooth 0..1 lift while a word is being sung, easing softly back to 0 right after it finishes. */
export function wordLift(pos: number, time: number, end: number): number {
  if (pos <= time || end <= time) return 0;
  const dur = end - time;
  const rise = Math.min(0.14, dur * 0.35);
  if (pos < time + rise && rise > 0) {
    const t = (pos - time) / rise;
    return t * (2 - t);
  }
  if (pos <= end) return 1;
  const fall = 0.18;
  if (pos < end + fall) {
    const t = 1 - (pos - end) / fall;
    return t * t;
  }
  return 0;
}

/** True when a word or one of its syllables is held longer than 1 s. */
export function isHeldWord(time: number, end: number, parts?: TimedSyllable[]): boolean {
  if (end - time > 1.0) return true;
  return !!parts?.some((p) => p.end - p.time > 1.0);
}

/** Soft 0..1 glow envelope for words held longer than 1 s. */
export function wordGlow(pos: number, time: number, end: number, parts?: TimedSyllable[]): number {
  if (!isHeldWord(time, end, parts)) return 0;
  if (pos <= time || pos >= end || end <= time) return 0;
  return Math.sin(((pos - time) / (end - time)) * Math.PI);
}

const RTL_STRONG = /[\u0590-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LTR_STRONG = /[A-Za-z\u00C0-\u024F\u0370-\u052F\u1100-\u11FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/;

/** True when the first strong directional character in `text` is right-to-left (Arabic, Hebrew, etc.). */
export function isRtlLine(text: string): boolean {
  for (const ch of text) {
    if (RTL_STRONG.test(ch)) return true;
    if (LTR_STRONG.test(ch)) return false;
  }
  return false;
}

/**
 * Opacity of a lyric line by distance from the active line.
 * While following: d=0 is 1.0 (>= 7.5:1), d=1 (0.64) and d=2 (0.54) stay >= 3:1 across every built-in
 * theme and cover (white, black, neon); farther lines dim further for depth.
 * While reading (hover/focus/scrolled): every line lifts to >= 0.74 (>= 4.7:1).
 */
export function lineOpacity(distance: number, reading = false): number {
  const d = Math.abs(distance);
  if (d === 0) return 1;
  if (reading) return d === 1 ? 0.82 : 0.74;
  if (d === 1) return 0.64;
  if (d === 2) return 0.54;
  if (d === 3) return 0.38;
  return 0.26;
}

/** Blur radius in px for a line in Now Playing; always 0 in side panel, reading mode, or reduced motion. */
export function lineBlur(distance: number, stage: boolean, reading = false, reducedMotion = false): number {
  if (!stage || reading || reducedMotion) return 0;
  const d = Math.abs(distance);
  if (d === 0) return 0;
  if (d === 1) return 0.6;
  if (d === 2) return 1.2;
  if (d === 3) return 1.9;
  return 2.6;
}

/** Per-line stagger delay in ms for FLIP transitions so lines cascade after each other. */
export function flipDelay(index: number, activeIndex: number, direction: 1 | -1 = 1): number {
  const delta = direction >= 0 ? index - activeIndex : activeIndex - index;
  if (delta <= 0) return 0;
  return Math.min(210, delta * 30);
}

export function hasWordTimes(lines: TimedLine[]): boolean {
  return lines.some((l) => (l.words?.length ?? 0) > 0);
}

/** A rest longer than 5 s between this line and the next, or before the first line. */
export function gapWindow(lines: TimedLine[], index: number): { start: number; end: number } | null {
  if (!lines.length) return null;
  if (index < 0) {
    return lines[0].time > 5 ? { start: 0, end: lines[0].time } : null;
  }
  const line = lines[index];
  const next = lines[index + 1];
  if (!line || !next) return null;
  const start = line.end ?? line.words?.[line.words.length - 1]?.end ?? next.time;
  return next.time - start > 5 ? { start, end: next.time } : null;
}

/**
 * State of a 3-dot instrumental rest at `pos`.
 * Dots fill sequentially across the rest and close smoothly just before the next line begins.
 */
export function gapState(
  pos: number,
  start: number,
  end: number,
): { active: boolean; dots: [number, number, number]; closing: number } {
  if (pos < start || pos >= end || end <= start) {
    return { active: false, dots: [0, 0, 0], closing: 0 };
  }
  const dur = end - start;
  const closeDur = Math.min(0.45, dur * 0.12);
  const closeAt = end - closeDur;
  const fillEnd = Math.max(start + 0.01, closeAt);
  const p = wordFill(pos, start, fillEnd);
  const dot = (i: number) => {
    const a = i / 3;
    const b = (i + 1) / 3;
    return p <= a ? 0 : p >= b ? 1 : (p - a) / (b - a);
  };
  const closing = pos >= closeAt && closeDur > 0 ? Math.min(1, (pos - closeAt) / closeDur) : 0;
  return { active: true, dots: [dot(0), dot(1), dot(2)], closing };
}

/** Position between 250 ms events, frozen when paused. */
export function interpPos(eventPos: number, eventAt: number, now: number, playing: boolean): number {
  if (!playing) return eventPos;
  return eventPos + Math.max(0, now - eventAt) / 1000;
}

export type PosSmoother = {
  pos: number;
  eventPos: number;
  eventAt: number;
  lastNow: number;
  initialized: boolean;
};

export function createSmoother(pos = 0, now = 0): PosSmoother {
  return { pos, eventPos: pos, eventAt: now, lastNow: now, initialized: false };
}

/**
 * Feed an uneven 100-250 ms engine position tick into the smoother.
 * Snaps immediately on seeks (backwards > 0.35 s, forward > 1.0 s, paused, or explicit seek),
 * and never steps backwards on normal playback jitter.
 */
export function pushEnginePos(
  s: PosSmoother,
  eventPos: number,
  now: number,
  playing: boolean,
  forceSnap = false,
): { pos: number; jumped: boolean } {
  const isJump =
    !s.initialized ||
    forceSnap ||
    !playing ||
    eventPos < s.pos - 0.35 ||
    eventPos > s.pos + 1.0;
  s.eventPos = eventPos;
  s.eventAt = now;
  if (isJump) {
    s.pos = eventPos;
    s.lastNow = now;
    s.initialized = true;
    return { pos: s.pos, jumped: true };
  }
  return { pos: s.pos, jumped: false };
}

/** Advance the smoothed position by one animation frame while staying strictly monotonic. */
export function stepSmoother(s: PosSmoother, now: number, playing: boolean): number {
  if (!playing) {
    s.lastNow = now;
    return s.pos;
  }
  const dt = Math.min(0.1, Math.max(0, (now - s.lastNow) / 1000));
  s.lastNow = now;
  const target = s.eventPos + Math.max(0, now - s.eventAt) / 1000;
  const err = target - s.pos;
  // Gently converge toward the engine clock without ever stepping backwards.
  const rate = Math.min(1.25, Math.max(0.25, 1 + err * 2.5));
  s.pos = Math.max(s.pos, s.pos + dt * rate);
  return s.pos;
}

/** Effective lyric lookup position for a per-song timing offset (-0.25 = earlier, +0.25 = later). */
export function applyTimingShift(pos: number, offset: number): number {
  return Math.max(0, pos - offset);
}

/** Song timestamp to seek to when clicking a line with a timing offset active. */
export function seekTimeForLine(lineTime: number, offset: number): number {
  return Math.max(0, lineTime + offset);
}

/** Adjust timing offset in clean 0.25 s steps, clamped to [-15, 15]. */
export function stepTimingShift(offset: number, delta: number): number {
  const next = Math.round((offset + delta) * 100) / 100;
  const clamped = Math.min(TIMING_LIMIT, Math.max(-TIMING_LIMIT, next));
  return clamped === 0 ? 0 : clamped;
}

export function formatTimingShift(offset: number): string {
  const v = Math.abs(offset) < 0.005 ? 0 : offset;
  return `${v > 0 ? "+" : ""}${v.toFixed(2)} s`;
}

function defaultStore(): Store | null {
  return typeof localStorage === "undefined" ? null : localStorage;
}

function parseTimingList(raw: string | null): Array<[string, number]> {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: Array<[string, number]> = [];
    for (const item of parsed) {
      if (
        Array.isArray(item) &&
        typeof item[0] === "string" &&
        typeof item[1] === "number" &&
        Number.isFinite(item[1])
      ) {
        out.push([item[0], item[1]]);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function loadTimingShift(songKey: string, store: Store | null = defaultStore()): number {
  if (!songKey || !store) return 0;
  const list = parseTimingList(store.getItem(TIMING_STORAGE_KEY));
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i][0] === songKey) return stepTimingShift(list[i][1], 0);
  }
  return 0;
}

/** Save a song's timing shift in localStorage, retaining at most the newest 300 songs. */
export function saveTimingShift(
  songKey: string,
  offset: number,
  store: Store | null = defaultStore(),
  max = MAX_SAVED_TIMINGS,
): void {
  if (!songKey || !store) return;
  const clean = stepTimingShift(offset, 0);
  const list = parseTimingList(store.getItem(TIMING_STORAGE_KEY)).filter(([k]) => k !== songKey);
  if (clean !== 0) list.push([songKey, clean]);
  const trimmed = list.length > max ? list.slice(list.length - max) : list;
  try {
    store.setItem(TIMING_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage quota errors
  }
}

export function loadTextSize(store: Store | null = defaultStore()): TextSize {
  const raw = store?.getItem(SIZE_STORAGE_KEY);
  return raw === "s" || raw === "m" || raw === "l" ? raw : "m";
}

export function saveTextSize(size: TextSize, store: Store | null = defaultStore()): void {
  try {
    store?.setItem(SIZE_STORAGE_KEY, size);
  } catch {
    // ignore storage quota errors
  }
}
