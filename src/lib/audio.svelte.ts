import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { EQ_BANDS, recommendedPreamp, type AudioDevice, type ReplayGainMode } from "./settings";
import {
  clampCrossfadeSecs,
  defaultCrossfadeState,
  loadAudioObject,
  parseCrossfade,
  saveAudioObject,
  type CrossfadeState,
} from "./crossfade";


export type EqSettings = {
  enabled: boolean;
  preamp: number;
  // when true, preamp follows recommendedPreamp to prevent clipping
  autoPreamp: boolean;
  gains: number[];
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

const MIN_GAIN = -12;
const MAX_GAIN = 12;
const MIN_PREAMP = -24;
const MAX_PREAMP = 24;

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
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
  } as EqSettings,
  replaygain: {
    mode: "off" as ReplayGainMode,
    preamp: 0,
  } as ReplayGainSettings,
  crossfade: defaultCrossfadeState() as CrossfadeState,
  // the user's preferred device id; null means follow the system default
  device: null as string | null,
  devices: [] as AudioDevice[],
  // what Rust is currently playing through, and whether it had to fall back from `device`
  activeDevice: null as string | null,
  deviceFallback: false,
  // the last command Rust refused, in words for the settings page
  error: null as string | null,
});

type SavedAudio = {
  eq?: Partial<EqSettings>;
  replaygain?: Partial<ReplayGainSettings>;
  crossfade?: Partial<CrossfadeState>;
  device?: string | null;
};

function isReplayGainMode(v: unknown): v is ReplayGainMode {
  return v === "off" || v === "track" || v === "album";
}

function loadSaved() {
  if (typeof localStorage === "undefined") return;
  const saved = loadAudioObject(localStorage) as SavedAudio | null;
  if (!saved) return;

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
    }
    if (typeof saved.eq.autoPreamp === "boolean") {
      audio.eq.autoPreamp = saved.eq.autoPreamp;
    }
    if (audio.eq.autoPreamp) {
      audio.eq.preamp = recommendedPreamp(audio.eq.gains);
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

  audio.crossfade = parseCrossfade(saved.crossfade);

  if (typeof saved.device === "string" && saved.device.length > 0) {
    audio.device = saved.device;
  } else if (saved.device === null) {
    audio.device = null;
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
    },
    replaygain: {
      mode: audio.replaygain.mode,
      preamp: audio.replaygain.preamp,
    },
    crossfade: {
      enabled: audio.crossfade.enabled,
      secs: clampCrossfadeSecs(audio.crossfade.secs),
    },
    device: audio.device,
  };
  saveAudioObject(localStorage, payload);
}

const report = (what: string) => (e: unknown) => {
  audio.error = `Could not ${what}: ${e}`;
};

function syncEq() {
  return invoke("set_eq", {
    enabled: audio.eq.enabled,
    preamp: audio.eq.preamp,
    gains: [...audio.eq.gains],
  }).catch(report("change the equaliser"));
}

function syncReplaygain() {
  return invoke("set_replaygain", {
    mode: audio.replaygain.mode,
    preamp: audio.replaygain.preamp,
  }).catch(report("change volume levelling"));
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
    audio.eq.preamp = recommendedPreamp(audio.eq.gains);
  }
  save();
  return syncEq();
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

export function setCrossfade(patch: Partial<CrossfadeState>) {
  if (typeof patch.enabled === "boolean") {
    audio.crossfade.enabled = patch.enabled;
  }
  if (typeof patch.secs === "number" && Number.isFinite(patch.secs)) {
    audio.crossfade.secs = clampCrossfadeSecs(patch.secs);
  }
  save();
}

export function setDevice(id: string | null) {
  audio.device = id && id.length > 0 ? id : null;
  save();
  return invoke("set_audio_device", { id: audio.device }).catch(report("switch the output device"));
}

export async function refreshDevices(): Promise<AudioDevice[]> {
  try {
    const list = await invoke<AudioDevice[]>("audio_devices");
    audio.devices = list;
    return list;
  } catch (e) {
    report("list the output devices")(e);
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
