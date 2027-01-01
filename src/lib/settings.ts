import { cmpVersion, contrast, cssVars, type ContrastCheck, type Theme, type ThemeTag } from "$lib/themes";

export type SettingsSection = "appearance" | "sound" | "library" | "about";

export const SETTINGS_SECTIONS: readonly { id: SettingsSection; label: string }[] = [
  { id: "appearance", label: "Appearance" },
  { id: "sound", label: "Sound" },
  { id: "library", label: "Library" },
  { id: "about", label: "About" },
];

export const SUBMIT_THEME_URL = "https://github.com/christufur/plinth/blob/main/themes/README.md";

export type AudioDevice = {
  id: string;
  name: string;
  default: boolean;
};

export type ReplayGainMode = "off" | "track" | "album";

export type EqState = {
  enabled: boolean;
  preamp: number;
  gains: number[];
};

export type ReplayGainState = {
  mode: ReplayGainMode;
  preamp: number;
};

export const EQ_BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const EQ_LABELS = ["31", "62", "125", "250", "500", "1k", "2k", "4k", "8k", "16k"] as const;
export const EQ_MIN = -12;
export const EQ_MAX = 12;
// neighbouring boosts add up, so the preamp must be able to go below one band's limit
export const PREAMP_MIN = -24;

export type EqPreset = {
  id: string;
  name: string;
  gains: readonly number[];
};

export const EQ_PRESETS: readonly EqPreset[] = [
  { id: "flat", name: "Flat", gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { id: "bass", name: "Bass", gains: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0] },
  { id: "treble", name: "Treble", gains: [0, 0, 0, 0, 0, 1, 2, 4, 5, 6] },
  { id: "vocal", name: "Vocal", gains: [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1] },
  { id: "loudness", name: "Loudness", gains: [5, 4, 2, 0, -1, -1, 0, 2, 4, 5] },
];

export const REPLAYGAIN_MODES: readonly { id: ReplayGainMode; label: string; help: string }[] = [
  { id: "off", label: "Off", help: "Play every song at its recorded level with no loudness change." },
  { id: "track", label: "Track", help: "Level each song on its own, which suits mixed playlists and shuffle." },
  { id: "album", label: "Album", help: "Keep quiet and loud songs balanced within an album while levelling across albums." },
];

export type ShortcutItem = {
  keys: readonly string[];
  action: string;
};

// Matches the key bindings wired in src/routes/+page.svelte.
export const KEYBOARD_SHORTCUTS: readonly ShortcutItem[] = [
  { keys: ["Space"], action: "Play or pause" },
  { keys: ["←", "→"], action: "Seek back or forward 5 seconds" },
  { keys: ["N"], action: "Next track" },
  { keys: ["P"], action: "Previous track" },
  { keys: ["M"], action: "Mute or unmute" },
  { keys: ["S"], action: "Toggle shuffle" },
  { keys: ["R"], action: "Cycle repeat mode" },
  { keys: ["↑", "↓"], action: "Move track selection, or adjust volume when no list is open" },
  { keys: ["Shift+↑", "Shift+↓"], action: "Adjust volume anywhere" },
  { keys: ["Ctrl/⌘+F"], action: "Focus library search" },
  { keys: ["Ctrl/⌘+K"], action: "Open quick search" },
  { keys: ["Ctrl/⌘+[", "Ctrl/⌘+]"], action: "Go back or forward" },
  { keys: ["Alt+←", "Alt+→"], action: "Go back or forward" },
  { keys: ["F"], action: "Full screen on Now Playing" },
  { keys: ["Ctrl/⌘+1"], action: "Open Tracks" },
  { keys: ["Ctrl/⌘+2"], action: "Open Albums" },
  { keys: ["Ctrl/⌘+3"], action: "Open Artists" },
  { keys: ["Ctrl/⌘+4"], action: "Open Playlists" },
  { keys: ["Ctrl/⌘+5"], action: "Open Now Playing" },
  { keys: ["Esc"], action: "Close Now Playing, clear search, or cancel theme preview" },
  { keys: ["Ctrl/⌘+Shift+0"], action: "Restore the default theme" },
];

export function defaultEqState(): EqState {
  return { enabled: false, preamp: 0, gains: Array.from({ length: EQ_BANDS.length }, () => 0) };
}

export function defaultReplayGainState(): ReplayGainState {
  return { mode: "off", preamp: 0 };
}

export function clampDb(value: number, min = EQ_MIN): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.min(EQ_MAX, Math.max(min, value));
  const rounded = Math.round(clamped * 2) / 2;
  return rounded === 0 ? 0 : rounded;
}

export function normalizeGains(gains: readonly number[]): number[] {
  return Array.from({ length: EQ_BANDS.length }, (_, i) => clampDb(gains[i] ?? 0));
}

// The same peaking filter as eq.rs (Audio EQ Cookbook, Q = sqrt 2), as its gain in dB at one frequency.
function bandDb(center: number, gain: number, hz: number): number {
  const fs = 44100;
  const a = 10 ** (gain / 40);
  const w0 = (2 * Math.PI * center) / fs;
  const alpha = Math.sin(w0) / (2 * Math.SQRT2);
  const w = (2 * Math.PI * hz) / fs;
  const power = (b0: number, b1: number, b2: number) =>
    (b0 + b1 * Math.cos(w) + b2 * Math.cos(2 * w)) ** 2 + (b1 * Math.sin(w) + b2 * Math.sin(2 * w)) ** 2;
  const mid = -2 * Math.cos(w0);
  return 10 * Math.log10(power(1 + alpha * a, mid, 1 - alpha * a) / power(1 + alpha / a, mid, 1 - alpha / a));
}

// Minus the highest point of all bands together, so boosts do not clip. Bands overlap: the sum is
// higher than the largest slider.
export function recommendedPreamp(gains: readonly number[]): number {
  const bands = normalizeGains(gains);
  if (!bands.some((g) => g > 0)) return 0;
  let peak = 0;
  for (let hz = 20; hz < 20000; hz *= 2 ** (1 / 12)) {
    peak = Math.max(peak, bands.reduce((sum, g, i) => sum + (g ? bandDb(EQ_BANDS[i], g, hz) : 0), 0));
  }
  return clampDb(-Math.ceil((peak - 0.05) * 2) / 2, PREAMP_MIN);
}

export function matchEqPreset(gains: readonly number[]): string | null {
  const norm = normalizeGains(gains);
  for (const preset of EQ_PRESETS) {
    if (preset.gains.every((g, i) => g === norm[i])) return preset.id;
  }
  return null;
}

export function formatDb(value: number, compact = false): string {
  const v = clampDb(value, PREAMP_MIN);
  const sign = v > 0 ? "+" : "";
  if (compact) {
    return `${sign}${Number.isInteger(v) ? v : v.toFixed(1)}`;
  }
  return `${sign}${v.toFixed(1)} dB`;
}

export function themeStyleAttr(t: Theme, mode?: "light" | "dark"): string {
  const parts = Object.entries(cssVars(t)).map(([k, v]) => `${k}:${v}`);
  if (mode) parts.push(`color-scheme:${mode}`);
  return parts.join(";");
}

export function filterThemes(themes: readonly Theme[], query: string, tag: ThemeTag | null): Theme[] {
  const q = query.trim().toLowerCase();
  return themes.filter((t) => {
    if (tag && !t.tags?.includes(tag)) return false;
    if (!q) return true;
    if (t.name.toLowerCase().includes(q)) return true;
    if (t.id.toLowerCase().includes(q)) return true;
    if (t.author.toLowerCase().includes(q)) return true;
    if (t.description?.toLowerCase().includes(q)) return true;
    if (t.tags?.some((item) => item.toLowerCase().includes(q))) return true;
    return false;
  });
}

export type ThemeCardStatus = {
  installed: boolean;
  builtin: boolean;
  updatable: boolean;
  installedVersion: string | null;
};

export function themeStatus(
  item: Theme,
  installed: readonly Theme[],
  builtinCheck: (id: string) => boolean,
): ThemeCardStatus {
  const builtin = builtinCheck(item.id);
  const found = installed.find((t) => t.id === item.id);
  const updatable = !builtin && !!found && cmpVersion(item.version, found.version) > 0;
  return {
    installed: !!found,
    builtin,
    updatable,
    installedVersion: found?.version ?? null,
  };
}

export function failingContrast(t: Theme): ContrastCheck[] {
  return contrast(t).filter((c) => !c.ok);
}

export type ContrastWarning = {
  themeName: string;
  count: number;
  pairs: string[];
  more: number;
};

export function buildContrastWarning(t: Theme, maxPairs = 8): ContrastWarning | null {
  const failed = failingContrast(t);
  if (failed.length === 0) return null;
  const shown = failed.slice(0, maxPairs).map((c) => `${c.pair} (${c.mode}, ${c.ratio}:1 vs ${c.min}:1)`);
  return {
    themeName: t.name,
    count: failed.length,
    pairs: shown,
    more: Math.max(0, failed.length - shown.length),
  };
}

export function errorMessage(err: unknown, fallback: string): string {
  if (typeof err === "string" && err.trim()) return err.trim();
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  return fallback;
}
