import builtinIndex from "../../themes/index.json";
import { readTheme } from "$lib/otherThemes";
import { contrast, cssVars, fontVars, isFontChoice, parseTheme, type FontChoice, type Theme } from "$lib/themes";

export type ThemeMode = "system" | "light" | "dark";

const STORAGE_KEY = "plinth.theme";
const LEGACY_KEY = "theme";
const DEFAULT_ID = "plinth";
const GALLERY_URL = "https://raw.githubusercontent.com/christufur/plinth-app/main/themes/index.json";
const MAX_GALLERY_BYTES = 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;

const BUILTIN_THEMES: Theme[] = builtinIndex.themes.map((t) => parseTheme(t));
export const isBuiltin = (id: string) => BUILTIN_IDS.has(id);
const BUILTIN_IDS = new Set(BUILTIN_THEMES.map((t) => t.id));
const DEFAULT_THEME = BUILTIN_THEMES.find((t) => t.id === DEFAULT_ID) ?? BUILTIN_THEMES[0];

const isMode = (v: unknown): v is ThemeMode => v === "system" || v === "light" || v === "dark";

const mq = typeof window !== "undefined" && typeof window.matchMedia === "function"
  ? window.matchMedia("(prefers-color-scheme: dark)")
  : null;

const resolveMode = (mode: ThemeMode): "light" | "dark" =>
  mode === "system" ? (mq?.matches ? "dark" : "light") : mode;

export const theme = $state({
  id: DEFAULT_ID,
  mode: "system" as ThemeMode,
  resolved: resolveMode("system") as "light" | "dark",
  font: null as FontChoice | null,
  display: null as FontChoice | null,
  installed: [...BUILTIN_THEMES] as Theme[],
  gallery: [...BUILTIN_THEMES] as Theme[],
  preview: null as Theme | null,
});

function findInstalled(id: string): Theme | undefined {
  return theme.installed.find((t) => t.id === id);
}

export const activeTheme = (): Theme => theme.preview ?? findInstalled(theme.id) ?? DEFAULT_THEME;

function mergeInstalled(custom: Theme[]): Theme[] {
  const byId = new Map<string, Theme>();
  for (const t of custom) byId.set(t.id, t);
  // built-in themes win: the reset shortcut must always lead back to one that is readable
  for (const t of BUILTIN_THEMES) byId.set(t.id, t);
  return [...byId.values()];
}

// built-in themes ship with the app, so only the user's own are stored
const customThemes = () => theme.installed.filter((t) => !BUILTIN_IDS.has(t.id));

function readLegacyMode(): ThemeMode {
  try {
    const raw = localStorage.getItem(LEGACY_KEY);
    if (raw === "light" || raw === "dark") return raw;
  } catch {
    // storage may be unavailable
  }
  return "system";
}

function loadFromStorage() {
  let id = DEFAULT_ID;
  let mode: ThemeMode = readLegacyMode();
  let font: FontChoice | null = null;
  let display: FontChoice | null = null;
  const custom: Theme[] = [];

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const data = JSON.parse(raw) as Record<string, unknown>;
      if (data && typeof data === "object" && !Array.isArray(data)) {
        if (isMode(data.mode)) mode = data.mode;
        if (isFontChoice(data.font)) font = data.font;
        if (isFontChoice(data.display)) display = data.display;
        if (Array.isArray(data.custom)) {
          for (const entry of data.custom) {
            try {
              custom.push(parseTheme(entry));
            } catch {
              // skip a damaged theme entry rather than blocking app start
            }
          }
        }
        const merged = mergeInstalled(custom);
        if (typeof data.id === "string" && merged.some((t) => t.id === data.id)) {
          id = data.id;
        }
        theme.installed = merged;
        theme.id = id;
        theme.mode = mode;
        theme.font = font;
        theme.display = display;
        return;
      }
    }
  } catch {
    // damaged save: fall back to defaults and never stop app start
  }

  theme.installed = [...BUILTIN_THEMES];
  theme.id = id;
  theme.mode = mode;
  theme.font = font;
  theme.display = display;
}

function saveToStorage() {
  try {
    const payload = { id: theme.id, mode: theme.mode, font: theme.font, display: theme.display, custom: customThemes() };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    if (theme.mode === "light" || theme.mode === "dark") {
      localStorage.setItem(LEGACY_KEY, theme.mode);
    } else {
      localStorage.removeItem(LEGACY_KEY);
    }
  } catch {
    // ignore storage quota or privacy-mode errors
  }
}

function syncDom() {
  const active = activeTheme();
  const resolved = resolveMode(theme.mode);
  theme.resolved = resolved;

  if (typeof document === "undefined") return;
  const root = document.documentElement.style;
  const vars = cssVars(active);
  // gallery preview always shows that theme's own fonts
  if (!theme.preview) {
    Object.assign(vars, fontVars(theme.font ?? active.font, theme.display ?? active.display));
  }
  for (const [name, value] of Object.entries(vars)) {
    root.setProperty(name, value);
  }
  root.colorScheme = theme.mode === "system" ? resolved : theme.mode;
}

export function setFontOverride(choice: FontChoice | null) {
  theme.font = choice && isFontChoice(choice) ? choice : null;
  saveToStorage();
  syncDom();
}

export function setDisplayOverride(choice: FontChoice | null) {
  theme.display = choice && isFontChoice(choice) ? choice : null;
  saveToStorage();
  syncDom();
}

export function applyTheme(id: string): boolean {
  if (!findInstalled(id)) return false;
  theme.preview = null;
  theme.id = id;
  saveToStorage();
  syncDom();
  return true;
}

export function previewTheme(t: Theme | null) {
  theme.preview = t ? parseTheme(t) : null;
  syncDom();
}

export function setMode(mode: ThemeMode) {
  theme.mode = mode;
  saveToStorage();
  syncDom();
}

export function toggleTheme() {
  setMode(theme.resolved === "dark" ? "light" : "dark");
}

export function install(raw: unknown): Theme {
  const parsed = parseTheme(raw);
  if (BUILTIN_IDS.has(parsed.id)) throw new Error(`"${parsed.id}" is the name of a built-in theme. Change the id in the file`);
  const idx = theme.installed.findIndex((t) => t.id === parsed.id);
  if (idx >= 0) theme.installed[idx] = parsed;
  else theme.installed.push(parsed);
  saveToStorage();
  if (theme.id === parsed.id) syncDom();
  return parsed;
}

export function uninstall(id: string): boolean {
  if (BUILTIN_IDS.has(id)) return false;
  const idx = theme.installed.findIndex((t) => t.id === id);
  if (idx < 0) return false;
  theme.installed.splice(idx, 1);
  if (theme.id === id) theme.id = DEFAULT_ID;
  saveToStorage();
  syncDom();
  return true;
}

/** Takes a Plinth, T3 Code or VS Code theme. `notes` say what could not come along. */
export function importTheme(text: string, fileName = ""): { theme: Theme; notes: string[] } {
  const { theme: read, notes } = readTheme(text, fileName);
  return { theme: install(read), notes };
}

export function exportTheme(id: string): string {
  const found = findInstalled(id);
  if (!found) throw new Error(`Theme "${id}" is not installed`);
  return `${JSON.stringify(found, null, 2)}\n`;
}

export function resetTheme() {
  theme.preview = null;
  theme.id = DEFAULT_ID;
  theme.mode = "system";
  theme.font = null;
  theme.display = null;
  saveToStorage();
  syncDom();
}

async function readTextLimited(res: Response, limit: number): Promise<string> {
  const headerLen = Number(res.headers.get("content-length"));
  if (Number.isFinite(headerLen) && headerLen > limit) {
    throw new Error("Gallery index exceeds size limit");
  }
  if (!res.body) {
    const text = await res.text();
    if (new TextEncoder().encode(text).byteLength > limit) {
      throw new Error("Gallery index exceeds size limit");
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new Error("Gallery index exceeds size limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(joined);
}

export async function refreshGallery(): Promise<Theme[]> {
  // dynamic import keeps popout/+page.svelte from loading online.svelte -> library.svelte
  const { online } = await import("$lib/online.svelte");
  if (!online.enabled) {
    theme.gallery = [...BUILTIN_THEMES];
    return theme.gallery;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(GALLERY_URL, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await readTextLimited(res, MAX_GALLERY_BYTES);
    const data = JSON.parse(text) as { themes?: unknown };
    if (!data || !Array.isArray(data.themes)) {
      throw new Error("Gallery index has no themes list");
    }
    const parsed: Theme[] = [];
    // the app's own copy of a built-in theme is the one that applies, so it is also the one shown
    const seen = new Set<string>(BUILTIN_IDS);
    for (const entry of data.themes) {
      try {
        const t = parseTheme(entry);
        // the theme check in CI refuses unreadable themes, so one here means the index was changed by hand
        if (!seen.has(t.id) && contrast(t).every((c) => c.ok)) {
          seen.add(t.id);
          parsed.push(t);
        }
      } catch {
        // skip any bad entry so one broken theme cannot break the gallery
      }
    }
    theme.gallery = [...BUILTIN_THEMES, ...parsed];
  } catch (e) {
    // the built-in themes stay usable, and the page says that the download failed
    theme.gallery = [...BUILTIN_THEMES];
    throw e;
  } finally {
    clearTimeout(timer);
  }
  return theme.gallery;
}

if (typeof window !== "undefined") {
  loadFromStorage();
  syncDom();

  mq?.addEventListener("change", () => {
    if (theme.mode === "system") syncDom();
  });

  // other windows (such as the mini player popout) follow theme and mode changes live
  window.addEventListener("storage", (e) => {
    if (e.key === STORAGE_KEY || e.key === LEGACY_KEY || e.key === null) {
      loadFromStorage();
      syncDom();
    }
  });
}
