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
