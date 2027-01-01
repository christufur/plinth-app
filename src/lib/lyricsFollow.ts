// pure helpers for lyrics following and playback error formatting

export const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/** Compute the scrollTop that centers a lyric line inside its scroll container. */
export function centeredScrollTop(lineTop: number, lineHeight: number, containerHeight: number): number {
  return Math.max(0, lineTop - containerHeight / 2 + lineHeight / 2);
}

/** Decide whether a scroll event came from the user rather than our own smooth auto-scroll. */
export function isManualScroll(now: number, programmaticUntil: number): boolean {
  return now >= programmaticUntil;
}

/** Format a readable error message for a failed track path without inventing technical details. */
export function formatPlayError(path: string, title?: string | null): string {
  const name = title?.trim() || path.split(/[\\/]/).filter(Boolean).pop() || "this track";
  return `Couldn’t play ${name}`;
}

export type TimedWord = { time: number; end: number; text: string };
export type TimedLine = { time: number; end?: number; words?: TimedWord[] };

/** How far a word has been sung, 0 before it starts and 1 once it ends. */
export function wordFill(pos: number, time: number, end: number): number {
  if (pos <= time) return 0;
  if (end <= time || pos >= end) return 1;
  return (pos - time) / (end - time);
}

/** Opacity of a lyric line by how many lines it sits from the one now sung. */
export function lineOpacity(distance: number): number {
  const d = Math.abs(distance);
  if (d === 0) return 1;
  if (d === 1) return 0.78;
  if (d === 2) return 0.7;
  if (d === 3) return 0.64;
  // floor keeps --text at 4.5:1 after the scrim, including light theme on neon
  return 0.6;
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

/** Position between 250 ms events, frozen when paused. */
export function interpPos(eventPos: number, eventAt: number, now: number, playing: boolean): number {
  if (!playing) return eventPos;
  return eventPos + Math.max(0, now - eventAt) / 1000;
}
