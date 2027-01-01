import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export const EQ_BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;

export type AudioDevice = {
  id: string;
  name: string;
  default: boolean;
};

export type ReplayGainMode = "off" | "track" | "album";

export type EqPreset = {
  name: string;
  gains: number[];
};

export type EqSettings = {
  enabled: boolean;
  preamp: number;
  // when true, preamp tracks minus the largest positive band boost to prevent clipping
  autoPreamp: boolean;
  gains: number[];
  preset: string | null;
};

export type ReplayGainSettings = {
  mode: ReplayGainMode;
  preamp: number;
};

type DeviceChangedEvent = {
  preferred: string | null;
  active: string | null;
  fallback: boolean;
};

export const EQ_PRESETS: EqPreset[] = [
  { name: "Flat", gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { name: "Bass boost", gains: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0] },
  { name: "Treble boost", gains: [0, 0, 0, 0, 0, 0, 2, 4, 5, 6] },
  { name: "Vocal", gains: [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1] },
  { name: "Loudness", gains: [5, 4, 2, 0, -1, -1, 0, 2, 4, 5] },
  { name: "Small speakers", gains: [-4, -2, 1, 3, 3, 2, 2, 3, 2, 0] },
];

const STORAGE_KEY = "audio";
const MIN_GAIN = -12;
const MAX_GAIN = 12;
const MIN_PREAMP = -24;
const MAX_PREAMP = 24;

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

// minus the largest boost so boosted bands do not clip, and 0 when nothing is boosted
export function autoPreamp(gains: readonly number[]): number {
  const peak = Math.max(0, ...gains);
  return peak > 0 ? -peak : 0;
}

function matchPreset(gains: readonly number[]): string | null {
  for (const preset of EQ_PRESETS) {
    if (preset.gains.every((g, i) => Math.abs(g - gains[i]) < 1e-6)) {
      return preset.name;
    }
  }
  return null;
}

function defaultGains(): number[] {
  return EQ_BANDS.map(() => 0);
}

export const audio = $state({
  eq: {
    enabled: false,
    preamp: 0,
    autoPreamp: true,
    gains: defaultGains(),
    preset: "Flat" as string | null,
  } as EqSettings,
  replaygain: {
    mode: "off" as ReplayGainMode,
    preamp: 0,
  } as ReplayGainSettings,
  // the user's preferred device id; null means follow the system default
  device: null as string | null,
  devices: [] as AudioDevice[],
  // what Rust is currently playing through, and whether it had to fall back from `device`
  activeDevice: null as string | null,
  deviceFallback: false,
});

type SavedAudio = {
  eq?: Partial<EqSettings>;
  replaygain?: Partial<ReplayGainSettings>;
  device?: string | null;
};

function isReplayGainMode(v: unknown): v is ReplayGainMode {
  return v === "off" || v === "track" || v === "album";
}

function loadSaved() {
  if (typeof localStorage === "undefined") return;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as SavedAudio | null;
    if (!saved || typeof saved !== "object") return;

    if (saved.eq && typeof saved.eq === "object") {
      if (typeof saved.eq.enabled === "boolean") {
        audio.eq.enabled = saved.eq.enabled;
      }
      if (
        Array.isArray(saved.eq.gains) &&
        saved.eq.gains.length === EQ_BANDS.length &&
        saved.eq.gains.every((g) => typeof g === "number" && Number.isFinite(g))
      ) {
        audio.eq.gains = saved.eq.gains.map((g) => clamp(g, MIN_GAIN, MAX_GAIN));
        audio.eq.preset = matchPreset(audio.eq.gains);
      }
      if (typeof saved.eq.autoPreamp === "boolean") {
        audio.eq.autoPreamp = saved.eq.autoPreamp;
      }
      if (audio.eq.autoPreamp) {
        audio.eq.preamp = autoPreamp(audio.eq.gains);
      } else if (typeof saved.eq.preamp === "number" && Number.isFinite(saved.eq.preamp)) {
        audio.eq.preamp = clamp(saved.eq.preamp, MIN_PREAMP, MAX_PREAMP);
      }
    }

    if (saved.replaygain && typeof saved.replaygain === "object") {
      if (isReplayGainMode(saved.replaygain.mode)) {
        audio.replaygain.mode = saved.replaygain.mode;
      }
      if (typeof saved.replaygain.preamp === "number" && Number.isFinite(saved.replaygain.preamp)) {
        audio.replaygain.preamp = clamp(saved.replaygain.preamp, MIN_PREAMP, MAX_PREAMP);
      }
    }

    if (typeof saved.device === "string" && saved.device.length > 0) {
      audio.device = saved.device;
    } else if (saved.device === null) {
      audio.device = null;
    }
  } catch {
    // a broken save only resets audio preferences, never the app start
    localStorage.removeItem(STORAGE_KEY);
  }
}

function save() {
  if (typeof localStorage === "undefined") return;
  const payload: SavedAudio = {
    eq: {
      enabled: audio.eq.enabled,
      preamp: audio.eq.preamp,
      autoPreamp: audio.eq.autoPreamp,
      gains: [...audio.eq.gains],
      preset: audio.eq.preset,
    },
    replaygain: {
      mode: audio.replaygain.mode,
      preamp: audio.replaygain.preamp,
    },
    device: audio.device,
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
}

function syncEq() {
  return invoke("set_eq", {
    enabled: audio.eq.enabled,
    preamp: audio.eq.preamp,
    gains: [...audio.eq.gains],
  }).catch(() => {});
}

function syncReplaygain() {
  return invoke("set_replaygain", {
    mode: audio.replaygain.mode,
    preamp: audio.replaygain.preamp,
  }).catch(() => {});
}

export function setEq(patch: Partial<EqSettings>) {
  if (typeof patch.enabled === "boolean") {
    audio.eq.enabled = patch.enabled;
  }
  if (
    patch.gains !== undefined &&
    patch.gains.length === EQ_BANDS.length &&
    patch.gains.every((g) => Number.isFinite(g))
  ) {
    audio.eq.gains = patch.gains.map((g) => clamp(g, MIN_GAIN, MAX_GAIN));
    audio.eq.preset = patch.preset !== undefined ? patch.preset : matchPreset(audio.eq.gains);
  } else if (patch.preset !== undefined) {
    audio.eq.preset = patch.preset;
  }
  if (typeof patch.autoPreamp === "boolean") {
    audio.eq.autoPreamp = patch.autoPreamp;
  }
  if (typeof patch.preamp === "number" && Number.isFinite(patch.preamp)) {
    // an explicit preamp takes over until the caller turns autoPreamp back on
    if (patch.autoPreamp !== true) {
      audio.eq.autoPreamp = false;
    }
    audio.eq.preamp = clamp(patch.preamp, MIN_PREAMP, MAX_PREAMP);
  }
  if (audio.eq.autoPreamp) {
    audio.eq.preamp = autoPreamp(audio.eq.gains);
  }
  save();
  return syncEq();
}

export function setBand(index: number, gain: number) {
  if (!Number.isInteger(index) || index < 0 || index >= EQ_BANDS.length || !Number.isFinite(gain)) {
    return Promise.resolve();
  }
  const gains = [...audio.eq.gains];
  gains[index] = clamp(gain, MIN_GAIN, MAX_GAIN);
  return setEq({ gains });
}

export function applyPreset(name: string) {
  const preset = EQ_PRESETS.find((p) => p.name === name) ??
    EQ_PRESETS.find((p) => p.name.toLowerCase() === name.toLowerCase());
  if (!preset) return Promise.resolve();
  return setEq({ gains: [...preset.gains], preset: preset.name });
}

export function setReplaygain(patch: Partial<ReplayGainSettings>) {
  if (patch.mode !== undefined && isReplayGainMode(patch.mode)) {
    audio.replaygain.mode = patch.mode;
  }
  if (typeof patch.preamp === "number" && Number.isFinite(patch.preamp)) {
    audio.replaygain.preamp = clamp(patch.preamp, MIN_PREAMP, MAX_PREAMP);
  }
  save();
  return syncReplaygain();
}

export function setDevice(id: string | null) {
  audio.device = id && id.length > 0 ? id : null;
  save();
  return invoke("set_audio_device", { id: audio.device }).catch(() => {});
}

export async function refreshDevices(): Promise<AudioDevice[]> {
  try {
    const list = await invoke<AudioDevice[]>("audio_devices");
    audio.devices = list;
    return list;
  } catch {
    return audio.devices;
  }
}

loadSaved();
void syncEq();
void syncReplaygain();
if (audio.device !== null) {
  void invoke("set_audio_device", { id: audio.device }).catch(() => {});
}
void refreshDevices();

listen<DeviceChangedEvent>("audio_device_changed", (e) => {
  // keep the user's preferred device even when Rust fell back to the system default
  audio.device = e.payload.preferred;
  audio.activeDevice = e.payload.active;
  audio.deviceFallback = e.payload.fallback;
  void refreshDevices();
}).catch(() => {});
