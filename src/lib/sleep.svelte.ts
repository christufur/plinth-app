// the running sleep timer: a clock time, or the end of the song (player.stopAtEnd)
import { invoke } from "@tauri-apps/api/core";
import { player, setVolume } from "$lib/player.svelte";
import { newTimer, restore, tickSleep, type Timer } from "$lib/sleep";

const state = $state({ until: 0, now: 0 });
let timer: Timer | null = null;
let tick: ReturnType<typeof setInterval> | undefined;

export const sleep = {
  get on() {
    return !!state.until || player.stopAtEnd;
  },
  // seconds left; in end-of-song mode the rest of the song
  get left() {
    return state.until
      ? Math.max(0, Math.ceil((state.until - state.now) / 1000))
      : Math.max(0, Math.ceil(player.duration - player.pos));
  },
  get endOfSong() {
    return player.stopAtEnd;
  },
};

function stop() {
  clearInterval(tick);
  timer = null;
  state.until = 0;
}

async function run() {
  if (!timer) return;
  const step = tickSleep(timer, Date.now(), player.volume, player.state === "playing");
  timer = step.timer;
  state.now = Date.now();
  if (!timer) stop();
  if (step.pause) await invoke("pause");
  if (step.volume !== undefined) setVolume(step.volume);
}

export function cancelSleep() {
  player.stopAtEnd = false;
  const back = timer && restore(timer, player.volume);
  stop();
  if (typeof back === "number") setVolume(back);
}

// a new choice replaces the running one
export function sleepIn(minutes: number) {
  cancelSleep();
  state.now = Date.now();
  timer = newTimer(minutes, state.now);
  state.until = timer.until;
  tick = setInterval(run, 200);
}

export function sleepAtSongEnd() {
  cancelSleep();
  player.stopAtEnd = true;
}
