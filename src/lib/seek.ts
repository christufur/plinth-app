// pure seek bar helpers: no runes, so `bun test` can import them

export type PendingSeek = {
  target: number;
  until: number;
};

/** Clamp a seek position in seconds to [0, duration]. */
export function clampTime(secs: number, duration: number): number {
  if (!Number.isFinite(secs) || !Number.isFinite(duration) || duration <= 0) return 0;
  return Math.min(duration, Math.max(0, secs));
}

/** Map a pointer X coordinate inside a track rect to a clamped time in seconds. */
export function timeFromPointer(clientX: number, rectLeft: number, rectWidth: number, duration: number): number {
  if (rectWidth <= 0 || duration <= 0) return 0;
  const ratio = Math.min(1, Math.max(0, (clientX - rectLeft) / rectWidth));
  return clampTime(ratio * duration, duration);
}

/** Compute the percentage [0, 100] of a position along a duration. */
export function percentOf(pos: number, duration: number): number {
  if (!Number.isFinite(pos) || !Number.isFinite(duration) || duration <= 0) return 0;
  return (clampTime(pos, duration) / duration) * 100;
}

/** Compute the new seek target for a keyboard event on the slider, or null if unhandled. */
export function stepKey(key: string, shiftKey: boolean, pos: number, duration: number): number | null {
  if (duration <= 0) return null;
  const small = shiftKey ? 15 : 5;
  switch (key) {
    case "ArrowLeft":
    case "ArrowDown":
      return clampTime(pos - small, duration);
    case "ArrowRight":
    case "ArrowUp":
      return clampTime(pos + small, duration);
    case "PageDown":
      return clampTime(pos - 15, duration);
    case "PageUp":
      return clampTime(pos + 15, duration);
    case "Home":
      return 0;
    case "End":
      return duration;
    default:
      return null;
  }
}

// Grace window after committing a seek so an in-flight position tick from before the seek
// cannot snap the thumb back to the old position.
export const SEEK_SETTLE_MS = 650;
// Distance in seconds within which a backend position tick counts as confirming the seek.
export const SEEK_CONFIRM_TOLERANCE = 1.5;

/**
 * Resolve which position to display on the bar, holding `pending.target` until either
 * the backend catches up near it or the grace window expires.
 */
export function resolveSeekPos(
  playerPos: number,
  scrubbing: boolean,
  scrubPos: number,
  pending: PendingSeek | null,
  now: number,
): { shown: number; pending: PendingSeek | null } {
  if (scrubbing) return { shown: scrubPos, pending };
  if (!pending) return { shown: playerPos, pending: null };
  if (now >= pending.until) return { shown: playerPos, pending: null };
  if (Math.abs(playerPos - pending.target) <= SEEK_CONFIRM_TOLERANCE) {
    return { shown: playerPos, pending: null };
  }
  return { shown: pending.target, pending };
}

/** Clamp a tooltip's center X (in pixels relative to the rail) so it stays inside the rail width. */
export function clampTooltipX(x: number, railWidth: number, halfTipWidth = 24): number {
  if (railWidth <= halfTipWidth * 2) return railWidth / 2;
  return Math.min(railWidth - halfTipWidth, Math.max(halfTipWidth, x));
}
