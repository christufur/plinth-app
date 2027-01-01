// Pure parts of the visualizer: smoothing, the bass level, colours from the cover, and the two switches.
import type { Rgb } from "$lib/ambient";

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

export const bass = (levels: Float32Array): number => band(levels, 0, 6);

function hsl(h: number, s: number, l: number): Rgb {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

const apart = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

/**
 * Three clear colours for the waves, back to front, from a small sample of the cover.
 * Lightness is fixed per theme, so a black or a white cover reads the same. A grey cover gives slate tones.
 */
export function pickColours(samples: Rgb[], light = false): [Rgb, Rgb, Rgb] {
  // twelve hue buckets, weighted by how colourful each pixel is
  const buckets = Array.from({ length: 12 }, () => ({ weight: 0, x: 0, y: 0, sat: 0 }));
  for (const [r, g, b] of samples) {
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const chroma = (max - min) / 255;
    if (chroma < 0.12) continue;
    const d = max - min;
    const hue = 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
    const bucket = buckets[Math.floor(hue / 30) % 12];
    bucket.weight += chroma;
    bucket.x += chroma * Math.cos((hue * Math.PI) / 180);
    bucket.y += chroma * Math.sin((hue * Math.PI) / 180);
    bucket.sat += chroma * (d / (255 - Math.abs(max + min - 255)));
  }
  const ranked = buckets.filter((b) => b.weight > 0).sort((a, b) => b.weight - a.weight);
  const total = ranked.reduce((sum, b) => sum + b.weight, 0);
  const lightness = light ? [0.4, 0.48, 0.34] : [0.5, 0.6, 0.78];
  // under about one colourful pixel in fifty, the cover counts as grey
  if (total < samples.length * 0.02 || !ranked.length) {
    return [hsl(218, 0.24, lightness[0]), hsl(205, 0.18, lightness[1]), hsl(38, 0.16, lightness[2])];
  }
  const picked: { hue: number; sat: number }[] = [];
  for (const b of ranked) {
    const hue = ((Math.atan2(b.y, b.x) * 180) / Math.PI + 360) % 360;
    // a stray pixel is not a colour of the cover
    if (b.weight < total * 0.08 || picked.some((p) => apart(p.hue, hue) < 35)) continue;
    picked.push({ hue, sat: Math.min(0.78, Math.max(0.5, b.sat / b.weight)) });
    if (picked.length === 3) break;
  }
  // a one-colour cover gets its neighbours, not a rainbow
  for (const turn of [35, -35]) {
    if (picked.length < 3) picked.push({ hue: (picked[0].hue + turn + 360) % 360, sat: picked[0].sat });
  }
  return picked.map((p, i) => hsl(p.hue, p.sat, lightness[i])) as [Rgb, Rgb, Rgb];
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
