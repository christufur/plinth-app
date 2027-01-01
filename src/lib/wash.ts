// Cover-colour wash helpers for Album and Playlist pages, reusing ambient.ts contrast math.
import { mix, saturate, scrimStrength, tintForTheme, type Rgb } from "./ambient";

export type HeroTitleScale = "normal" | "long" | "very-long";

/** Picks a heading scale so long album or playlist names stay readable without crowding the hero. */
export function heroTitleSize(title: string): HeroTitleScale {
  const len = title.trim().length;
  if (len > 48) return "very-long";
  if (len > 26) return "long";
  return "normal";
}

/** Chroma-weighted average colour from RGBA canvas pixels. Returns null when no opaque pixels exist. */
export function dominantColor(pixels: ArrayLike<number>): Rgb | null {
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let weight = 0;

  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    const r = pixels[i];
    const g = pixels[i + 1];
    const b = pixels[i + 2];
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    // prefer saturated regions over grey/black borders, while still reading monochrome art
    const w = 1 + (chroma / 255) * 4;
    rSum += r * w;
    gSum += g * w;
    bSum += b * w;
    weight += w;
  }

  if (weight === 0) return null;
  return saturate([rSum / weight, gSum / weight, bSum / weight], 1.25);
}

/** Soft wash colour mixed toward `ground` until every ink reaches at least 4.5:1 contrast. */
export function safeWashColor(
  raw: Rgb,
  inks: Rgb[],
  ground: Rgb,
  light: boolean,
): Rgb {
  const base = light ? tintForTheme([raw], true)[0] : raw;
  // keep the wash gentle even when a dark cover would allow stronger opacity
  const softFloor = light ? 0.52 : 0.56;
  const candidate = mix(base, ground, softFloor);
  const need = scrimStrength([candidate], inks, ground);
  const pull = need > 0 ? Math.min(1, need + 0.02) : 0;
  return mix(candidate, ground, pull);
}

export function rgbCss([r, g, b]: Rgb): string {
  return `rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)})`;
}
