// Samples a cover image into a theme-safe CSS wash colour using ambient.ts and wash.ts.
import { parseCssColor, type Rgb } from "$lib/ambient";
import { dominantColor, rgbCss, safeWashColor } from "$lib/wash";

function resolveToken(el: HTMLElement, name: string): Rgb | null {
  const probe = document.createElement("span");
  probe.style.color = `var(${name})`;
  el.appendChild(probe);
  const c = parseCssColor(getComputedStyle(probe).color);
  probe.remove();
  return c;
}

function readThemeColors(el: HTMLElement, light: boolean): { inks: Rgb[]; ground: Rgb } {
  const ground = resolveToken(el, "--ground") ?? (light ? [255, 255, 255] : [18, 18, 18]);
  const inks: Rgb[] = [];
  for (const name of ["--text", "--muted", "--accent"] as const) {
    const c = resolveToken(el, name);
    if (c) inks.push(c);
  }
  return { inks, ground };
}

/** Loads `url` into an 8x8 canvas and resolves to a contrast-safe `rgb(...)` wash colour, or null on failure. */
export function computeCoverWash(
  url: string,
  el: HTMLElement,
  light: boolean,
): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 8;
        canvas.height = 8;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, 8, 8);
        const data = ctx.getImageData(0, 0, 8, 8).data;
        const dom = dominantColor(data);
        if (!dom) {
          resolve(null);
          return;
        }
        const { inks, ground } = readThemeColors(el, light);
        if (!inks.length) {
          resolve(null);
          return;
        }
        resolve(rgbCss(safeWashColor(dom, inks, ground, light)));
      } catch {
        // tainted or unreadable image: omit the wash rather than failing
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}
