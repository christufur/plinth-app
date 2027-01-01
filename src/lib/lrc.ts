import { parseTtml } from "./ttml";

// LRC time tags: [mm:ss], [mm:ss.xx] or [mm:ss.xxx]; a line can carry several, one per repeat
const TIME = /\[(\d+):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
// Enhanced LRC word tags: <mm:ss.xx> before each word or syllable
const WORD = /<(\d+):(\d{1,2})(?:[.:](\d{1,3}))?>/g;

export type Syllable = { time: number; end: number; text: string };
export type Word = { time: number; end: number; text: string; parts?: Syllable[] };
export type Line = {
  time: number;
  end?: number;
  text: string;
  words?: Word[];
  agent?: "first" | "second";
  background?: boolean;
};

function fracOf(raw: string | undefined): number {
  return raw ? Number(raw.padEnd(3, "0")) / 1000 : 0;
}

function stamp(min: string, sec: string, frac?: string): number {
  return Number(min) * 60 + Number(sec) + fracOf(frac);
}

function wordsOf(body: string): { text: string; words?: Word[] } {
  WORD.lastIndex = 0;
  if (!WORD.test(body)) return { text: body.replace(WORD, "").trim() };
  WORD.lastIndex = 0;
  const words: Word[] = [];
  let cur: { time: number; end: number; text: string; parts: Syllable[] } | null = null;
  const flush = () => {
    if (!cur) return;
    const w: Word = { time: cur.time, end: cur.end, text: cur.text };
    if (cur.parts.length > 1) w.parts = cur.parts;
    words.push(w);
    cur = null;
  };
  const pushSlice = (startTime: number, endTime: number, raw: string) => {
    if (!raw || /^\s+$/.test(raw)) {
      flush();
      return;
    }
    const lead = /^\s/.test(raw);
    const trail = /\s$/.test(raw);
    const core = raw.replace(/\s+/g, " ").trim();
    if (!core) {
      flush();
      return;
    }
    if (lead) flush();
    const part: Syllable = { time: startTime, end: endTime, text: core };
    if (!cur) {
      cur = { time: startTime, end: endTime, text: core, parts: [part] };
    } else {
      cur.text += core;
      cur.end = endTime;
      cur.parts.push(part);
    }
    if (trail) flush();
  };

  let last = 0;
  let pending: { time: number; from: number } | null = null;
  for (let m = WORD.exec(body); m; m = WORD.exec(body)) {
    const nextTime = stamp(m[1], m[2], m[3]);
    if (pending) pushSlice(pending.time, nextTime, body.slice(pending.from, m.index));
    pending = { time: nextTime, from: m.index + m[0].length };
    last = m.index + m[0].length;
  }
  if (pending) pushSlice(pending.time, pending.time, body.slice(pending.from));
  flush();
  const text = (words.length ? words.map((w) => w.text).join(" ") : body.slice(last).replace(WORD, "")).trim();
  return words.length ? { text, words } : { text };
}

/** A synced lyrics sheet as sorted lines. Metadata tags ([ar:..], [offset:..]) and blank text drop out. */
export function parseLrc(text: string): Line[] {
  const lines: Line[] = [];
  // a hostile sheet (thousands of stamps on one long line) must not fill the DOM
  const MAX_LINES = 2000;
  for (const raw of text.split(/\r?\n/)) {
    const times: number[] = [];
    TIME.lastIndex = 0;
    for (let m = TIME.exec(raw); m; m = TIME.exec(raw)) {
      times.push(stamp(m[1], m[2], m[3]));
    }
    if (!times.length) continue;
    const body = raw.replace(TIME, "").trim();
    // an instrumental gap, not a line to show
    if (!body) continue;
    const parsed = wordsOf(body);
    if (!parsed.text) continue;
    for (const time of times.slice(0, MAX_LINES - lines.length)) {
      const line: Line = { time, text: parsed.text };
      if (parsed.words && times.length === 1) {
        line.words = parsed.words;
        const last = parsed.words[parsed.words.length - 1];
        if (last.end > last.time) line.end = last.end;
      }
      lines.push(line);
    }
  }
  const sorted = lines.sort((a, b) => a.time - b.time);
  for (let i = 0; i < sorted.length; i++) {
    const line = sorted[i];
    if (!line.words?.length) continue;
    const next = sorted[i + 1];
    const last = line.words[line.words.length - 1];
    if (last.end <= last.time) {
      const fallback = next ? next.time : last.time + 0.4;
      last.end = fallback;
      if (last.parts?.length) {
        const tail = last.parts[last.parts.length - 1];
        if (tail.end <= tail.time) tail.end = fallback;
      }
    }
    if (line.end == null) line.end = last.end;
  }
  return sorted;
}

/** LRC, enhanced LRC, or TTML (starts with `<`). Bad input gives no lines. */
export function parseSynced(text: string): Line[] {
  const t = text.trim();
  if (!t) return [];
  if (t.startsWith("<")) return parseTtml(t);
  return parseLrc(t);
}

/** Index of the line playing at `pos`, or -1 before the first one. Background vocals do not steal the sung line. */
export function lineAt(lines: Line[], pos: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= pos) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  while (found >= 0 && lines[found].background) found--;
  return found;
}
