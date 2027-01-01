import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  applyPlayStat,
  createPlayTracker,
  stepPlayTracker,
  summarizePlays,
  type Play,
  type PlayStats,
  type PlayTracker,
} from "$lib/history";
import { isLate } from "$lib/player.svelte";
import { notifyPlayingNow, playMetadataFor } from "$lib/listenbrainz.svelte";

// Raw state keeps 100k play entries and Maps out of deep Svelte proxies
let plays = $state.raw<Play[]>([]);
let stats = $state.raw<PlayStats>(summarizePlays([]));
let loaded = $state(false);
let error = $state<string | null>(null);

export const history = {
  get plays() {
    return plays;
  },
  get stats() {
    return stats;
  },
  get loaded() {
    return loaded;
  },
  get error() {
    return error;
  },
};

export const playCountOf = (path: string) => stats.counts.get(path) ?? 0;
export const lastPlayedOf = (path: string) => stats.lastPlayed.get(path);

// plays counted before load_plays returns; merged without duplicating a play already on disk
let early: Play[] = [];

async function load() {
  try {
    const saved = await invoke<Play[]>("load_plays");
    const seen = new Set(saved.map((p) => `${p.path}\t${p.at}`));
    const extra = early.filter((p) => !seen.has(`${p.path}\t${p.at}`));
    const merged = extra.length ? [...saved, ...extra] : saved;
    plays = merged;
    stats = summarizePlays(merged);
    early = [];
    loaded = true;
    error = null;
  } catch (e) {
    error = String(e);
  }
}
load();

function recordPlay(play: Play) {
  if (!loaded) early.push(play);
  plays = [...plays, play];
  stats = applyPlayStat(stats, play);
  const meta = playMetadataFor(play.path);
  invoke(
    "log_play",
    meta ? { path: play.path, at: play.at, ...meta } : { path: play.path, at: play.at },
  ).catch((e) => {
    error = String(e);
  });
}

export async function clearPlays(): Promise<boolean> {
  try {
    await invoke("clear_plays");
    plays = [];
    early = [];
    stats = summarizePlays([]);
    error = null;
    return true;
  } catch (e) {
    error = String(e);
    return false;
  }
}

// Watch the audio thread's own events so gapless hand-overs, repeat-one and restarts of the same
// track all register as new starts; the player only says which reports are late
let tracker: PlayTracker = createPlayTracker();

listen<string>("track_changed", (e) => {
  if (isLate(e.payload)) return;
  tracker = stepPlayTracker(tracker, { kind: "start", path: e.payload }).state;
  notifyPlayingNow(e.payload);
}).catch(() => {});

listen<"playing" | "paused" | "stopped">("state_changed", (e) => {
  tracker = stepPlayTracker(tracker, { kind: "state", playing: e.payload === "playing" }).state;
}).catch(() => {});

listen<[number, number]>("position", (e) => {
  const [pos, duration] = e.payload;
  const res = stepPlayTracker(tracker, {
    kind: "position",
    pos,
    duration,
    now: Date.now() / 1000,
  });
  tracker = res.state;
  if (res.play) recordPlay(res.play);
}).catch(() => {});

listen<string | null>("track_ended", (e) => {
  // a late end of the song before
  if (e.payload && e.payload !== tracker.path) return;
  tracker = stepPlayTracker(tracker, { kind: "end" }).state;
}).catch(() => {});
