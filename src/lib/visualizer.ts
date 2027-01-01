// Pure parts of the visualizer: smoothing, the beat, and the two switches.

export const BINS = 32;

export type VisualizerStatus = "live" | "idle" | "no-sound" | "unsupported";

/** Moves `shown` (0..1) toward a `spectrum` array (0..255): fast up, slow down. Returns the highest level left. */
export function follow(shown: Float32Array, target: ArrayLike<number>, dtMs: number): number {
  const up = 1 - Math.exp(-dtMs / 45);
  const down = 1 - Math.exp(-dtMs / 320);
  let max = 0;
  for (let i = 0; i < shown.length; i++) {
    const to = (target[i] ?? 0) / 255;
    shown[i] += (to - shown[i]) * (to > shown[i] ? up : down);
    if (shown[i] > max) max = shown[i];
  }
  return max;
}

/** Mean level of the bins `from`..`to` (end not counted). */
export function band(levels: Float32Array, from: number, to: number): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += levels[i];
  return sum / (to - from);
}

/** One value about every 26 ms, newest first; the shader reads it by distance from the middle, so a beat runs out as a ring. */
const STEP_MS = 26;

export class Pulse {
  readonly ring = new Float32Array(32);
  private usual = -1;
  private kick = 0;
  private waited = 0;

  /** Takes the smoothed levels. A beat is the low bands rising over their own slow average, so a held bass is none.
      Returns the strongest beat still on the way out. */
  step(levels: Float32Array, dtMs: number): number {
    const low = band(levels, 0, 6);
    if (this.usual < 0) this.usual = low;
    const hit = Math.min(1, Math.max(0, (low - this.usual - 0.05) * 3.5));
    this.usual += (low - this.usual) * (1 - Math.exp(-dtMs / 350));
    this.kick += (hit - this.kick) * (1 - Math.exp(-dtMs / (hit > this.kick ? 30 : 110)));
    for (this.waited += dtMs; this.waited >= STEP_MS; this.waited -= STEP_MS) {
      this.ring.copyWithin(1, 0, this.ring.length - 1);
      this.ring[0] = this.kick;
    }
    return Math.max(this.kick, ...this.ring);
  }

  reset() {
    this.ring.fill(0);
    this.kick = this.waited = 0;
    // silence is the average now, so the next sound is a beat
    this.usual = 0;
  }
}

/** One switch for Now Playing and one for the mini player, both off until turned on. */
export const VISUALIZER_KEY = "visualizer";
export const VISUALIZER_MINI_KEY = "visualizerMini";

const storage = () => (typeof localStorage === "undefined" ? null : localStorage);

export function visualizerEnabled(key: string, store: { getItem(k: string): string | null } | null = storage()): boolean {
  return store?.getItem(key) === "on";
}

export function setVisualizerEnabled(key: string, on: boolean, store: { setItem(k: string, v: string): void } | null = storage()) {
  store?.setItem(key, on ? "on" : "off");
}
