import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { backStep, findAhead, moveItem, nextStep, nextTrack, shuffleFrom, stepBack, stepUp, moveBetween, takeBack, songs, type Slot } from "$lib/queue";
import { library } from "$lib/library.svelte";
import { audio } from "$lib/audio.svelte";
import { crossfadeSecsFor, preloadLeadSecs } from "$lib/crossfade";
import { hide, say } from "$lib/notices.svelte";
import { endedLate, fromOtherEngine } from "$lib/source";

type PlayState = "playing" | "paused" | "stopped";

// Two lists, like Spotify:
// - context: the list a track was played from (album, artist, playlist, Tracks view), in its natural order
// - queue: tracks the user added by hand; they play first, then the context goes on where it stopped
export const player = $state({
  track: null as string | null,
  state: "stopped" as PlayState,
  pos: 0,
  duration: 0,
  volume: 1,
  context: [] as string[],
  // index in context of the last context track played; an index, because a path can be listed twice
  at: -1,
  queue: [] as string[],
  // the playing track came from the queue, not from context[at]
  fromQueue: false,
  // tracks played before the current one, oldest first
  history: [] as string[],
  shuffle: false,
  repeat: (localStorage.getItem("repeat") ?? "off") as "off" | "all" | "one",
  canUndo: false,
  // sleep timer "end of this song": the next natural end stops playback
  stopAtEnd: false,
});

// shortcut: kept in memory only, cleared on restart; persist it if people ask
const HISTORY = 100;
// set at once, before the track_changed event arrives
let now: string | null = null;
// history length when the current list began; before this, previous walks the list instead
let started = 0;
// how many tracks at the front of the queue got there by previous, not by being queued
let returned = 0;
// seconds into `now` to start from on the next play; set by a restored session, used once
let resumeAt = 0;
// the next track, decoded and waiting in the audio thread behind the playing one; see syncPreload
let staged: ReturnType<typeof nextTrack> = null;
let stagedFade = 0;
// what was taken back out of the audio thread last; its hand-over may already be on the way
let late: ReturnType<typeof nextTrack> = null;
// the last track an engine said it started since the last play; differs from `now` if a hand-over beat
// a change of the queue
let heard: string | null = null;
// `send` is false for a gapless hand-over: the audio thread is already on the track, so only the
// lists need to move
function start(path: string, send = true) {
  if (now) player.history = [...player.history, now].slice(-HISTORY);
  now = path;
  resumeAt = 0;
  // play empties the audio thread, and a hand-over has just used it up
  staged = late = heard = null;
  stagedFade = 0;
  return send ? invoke("play", { path }) : Promise.resolve();
}

// context before shuffling, restored when shuffle turns off; null once the user reorders it by hand
let ordered: string[] | null = null;
type Snapshot = { context: string[]; queue: string[]; ordered: string[] | null; shuffle: boolean; history?: string[] };
let undo: Snapshot | null = null;

// every change makes new arrays, so a snapshot never changes under us
function snapshot() {
  hide("queue", "context");
  undo = { context: player.context, queue: player.queue, ordered, shuffle: player.shuffle };
  player.canUndo = true;
}
function dropUndo() {
  undo = null;
  player.canUndo = false;
}

export const isLate = (path: string) => fromOtherEngine(path, now);
listen<string>("track_changed", (e) => {
  if (isLate(e.payload)) return;
  failed = 0;
  player.track = e.payload;
  player.pos = 0;
  // the audio thread ran into the staged track on its own, so there is no gap and no track_ended:
  // move the lists as that next(true) would, only without playing the track again
  const gapless = staged !== null && e.payload === staged.path;
  const overran = player.stopAtEnd && e.payload === late?.path;
  // the hand-over beat a change of the lists: it plays now, so it must not come again
  const beat = !gapless && !overran && e.payload !== now && e.payload === late?.path ? late : null;
  staged = late = null;
  stagedFade = 0;
  if (gapless || overran) next(true, false);
  if (beat) {
    const ahead = findAhead(player, beat.path, beat.step);
    if (ahead && "list" in ahead) playAt(ahead.list, false);
    else {
      if (ahead) {
        player.queue = player.queue.filter((_, k) => k !== ahead.queue);
        if (ahead.queue < returned) returned--;
        dropUndo();
      }
      player.fromQueue = true;
      start(beat.path, false);
    }
  }
  // the hand-over beat the cancel: stop at the very start of the next song
  if (overran) {
    player.stopAtEnd = false;
    invoke("pause");
  }
  heard = e.payload;
});
listen<PlayState>("state_changed", (e) => (player.state = e.payload));
listen<[number, number]>("position", (e) => ([player.pos, player.duration] = e.payload));
// a file Rust could not open (deleted, moved, unreadable): skip on as if it had ended, but stop after
// every track in the lists has failed in a row, so a list of only missing files cannot loop forever
let failed = 0;
listen<string>("play_failed", (e) => {
  if (e.payload !== now || ++failed > player.queue.length + player.context.length) return;
  next();
});
listen<string | null>("track_ended", (e) => {
  // the user picked another song just as this one ended: going on now would skip their pick
  if (endedLate(e.payload, now, heard)) return;
  player.state = "stopped";
  player.pos = 0;
  if (player.stopAtEnd) player.stopAtEnd = false;
  else next(true);
});

// gapless / crossfade: hand the next track to the audio thread shortly before this one ends, so
// it can run straight into it or start fading in. Late enough that a change of mind still lands
// before the hand-over.
$effect.root(() => {
  const byPath = $derived(new Map(library.tracks.map((t) => [t.path, t])));
  $effect(() => {
    const lead = preloadLeadSecs(audio.crossfade);
    const near = player.state !== "stopped" && player.duration > 0 && player.duration - player.pos <= lead;
    const want = near ? nextTrack(player, player.repeat, player.stopAtEnd) : null;
    const fade = want
      ? crossfadeSecsFor(
          player.track,
          want.path,
          player.track ? byPath.get(player.track) : undefined,
          byPath.get(want.path),
          want.step,
          audio.crossfade,
        )
      : 0;
    // a new track, or another queue, repeat, shuffle or fade length: the staged one is stale
    if (staged?.path === want?.path && staged?.step === want?.step && stagedFade === fade) return;
    if (staged) late = staged;
    staged = want;
    stagedFade = fade;
    invoke("preload", { path: want?.path ?? null, fadeSecs: fade }).catch(() => {});
  });
});

// hardware media keys, via the OS media controls in Rust; they name the action, the queue stays here.
// Toggle comes from the play/pause key; Play and Pause are the Control Center / SMTC buttons, so those
// follow the state instead of flipping it blindly.
function mediaKey(key: string) {
  const playing = player.state === "playing";
  if (key === "next") next();
  else if (key === "prev") prev();
  else if (key === "play") {
    if (!playing) toggle();
  } else if (key === "pause") {
    if (playing) toggle();
  } else toggle();
}
listen<string>("media_key", (e) => mediaKey(e.payload));

// the OS now-playing widget (Control Center, SMTC, MPRIS): title, artist, album and play state.
// `library.tracks` is read too, so tags that finish scanning update the widget.
$effect.root(() => {
  $effect(() => {
    const path = player.track;
    const playing = player.state === "playing";
    const t = path ? library.tracks.find((x) => x.path === path) : undefined;
    // not in the library yet (a download, a file that moved): the filename stands in for the title
    const title = t?.title ?? (path ? path.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, "") : null);
    invoke("set_now_playing", {
      title,
      // compilations credit the album artist
      artist: t ? t.album_artist ?? t.artist : null,
      album: t?.album ?? null,
      playing,
    // no media controls on this platform
    }).catch(() => {});
  });
});

export const playAt = (i: number, send = true) => {
  player.at = i;
  player.fromQueue = false;
  return start(player.context[i], send);
};
// play one track (from history) without changing the context or the queue
export function replay(path: string) {
  // ⏭ goes on with queue/list
  player.fromQueue = true;
  return start(path);
}
// play queue item k; the items before it are skipped, like clicking ahead in Spotify's queue
export function playQueued(k: number, send = true) {
  const path = player.queue[k];
  player.queue = player.queue.slice(k + 1);
  returned = Math.max(0, returned - k - 1);
  player.fromQueue = true;
  // the queue moved on; an old snapshot would bring played tracks back
  dropUndo();
  return start(path, send);
}

// start a new context; `i` is the clicked row, so a song listed twice plays the right copy.
// The hand-made queue stays and still plays before the rest of the new context.
export function play(path: string, context: string[], i = context.indexOf(path)) {
  dropUndo();
  hide("context");
  if (player.shuffle) {
    // the clicked track plays first, the rest in random order
    ordered = context;
    player.context = shuffleFrom(context, i);
    i = 0;
  } else {
    ordered = null;
    player.context = context;
  }
  const playing = playAt(i);
  started = player.history.length;
  returned = 0;
  return playing;
}

const contextLeft = () => Math.max(player.context.length - player.at - 1, 0);
export const upcoming = () => player.queue.length + contextLeft();
const back = () => backStep(player.history.length, started, player.at, player.fromQueue);
export const canPrev = () => back() !== null;

// `send` is false after a gapless hand-over: the track is already playing, so only the lists move
export function next(ended = false, send = true) {
  const step = nextStep(player.queue.length, contextLeft(), player.repeat, ended, player.context.length > 0);
  // still playing the same file: nothing moved, so a hand-over has nothing left to do
  if (step === "same") {
    staged = null;
    stagedFade = 0;
    // no history: it is the same play going round
    if (now && send) invoke("play", { path: now });
    return;
  }
  if (step === "queue") playQueued(0, send);
  else if (step === "list") playAt(player.at + 1, send);
  else if (step === "wrap") playAt(0, send);
}
export const canNext = () => upcoming() > 0 || (player.repeat === "all" && player.context.length > 0);
export function cycleRepeat() {
  player.repeat = player.repeat === "off" ? "all" : player.repeat === "all" ? "one" : "off";
  localStorage.setItem("repeat", player.repeat);
}
// shortcut: a track replayed from history also goes back into the queue; mark replays if that annoys anyone
export function prev() {
  const step = back();
  if (!step) return;
  let path: string;
  if (step === "list") {
    Object.assign(player, stepUp(player, returned));
    returned = 0;
    path = player.context[player.at];
  } else {
    if (player.fromQueue) returned++;
    if (step === "current") {
      path = player.context[player.at];
      // a queued track stays ahead, so next plays it again
      if (now) player.queue = [now, ...player.queue];
      player.fromQueue = false;
    } else {
      path = player.history.at(-1)!;
      player.history = player.history.slice(0, -1);
      if (now) Object.assign(player, stepBack(player, now, path));
    }
  }
  // the queue moved; an old snapshot would bring it back wrong
  dropUndo();
  // not start(): going back must not push the track we just left onto the history
  now = path;
  staged = late = heard = null;
  stagedFade = 0;
  return invoke("play", { path });
}

// shuffle mixes every other context track, also the ones already played; the hand-made queue keeps its order
export function toggleShuffle() {
  snapshot();
  player.shuffle = !player.shuffle;
  const current = player.context[player.at];
  if (player.shuffle) {
    ordered = player.context;
    player.context = shuffleFrom(player.context, player.at);
    if (player.at >= 0) player.at = 0;
  } else if (ordered) {
    player.context = ordered;
    player.at = ordered.indexOf(current);
    ordered = null;
  }
  // no `ordered`: the context was reordered while shuffled, so keep it as it is
}

// the message after songs went in at `i`; its undo takes out only those that have not played
function added(list: "queue" | "context", i: number, n: number, text: string, was = ordered) {
  const after = player[list];
  say(
    text,
    () => {
      const out = takeBack(player[list], after, i, n, list === "context" ? player.at : -1);
      if (!out) return;
      // the shuffle-off order comes back only if none of the songs stays
      if (list === "context" && out.length === player.context.length - n) ordered = was;
      // a song that previous put back may be among those taken out
      if (list === "queue") returned = 0;
      player[list] = out;
      dropUndo();
    },
    list,
  );
}

// nothing playing: start the tracks instead of queueing them
export function playNext(paths: string[]) {
  if (!player.track) return void play(paths[0], paths, 0);
  snapshot();
  // these go in front, so the returned tracks no longer sit at the head
  returned = 0;
  player.queue = [...paths, ...player.queue];
  added("queue", 0, paths.length, `${songs(paths.length)} will play next`);
}
export function addToQueue(paths: string[]) {
  if (!player.track) return void play(paths[0], paths, 0);
  snapshot();
  const i = player.queue.length;
  player.queue = [...player.queue, ...paths];
  added("queue", i, paths.length, `${songs(paths.length)} added to the queue`);
}
// dropped songs, before queue item i
export function insertInQueue(i: number, paths: string[]) {
  if (!player.track) return addToQueue(paths);
  snapshot();
  returned = 0;
  player.queue = [...player.queue.slice(0, i), ...paths, ...player.queue.slice(i)];
  added("queue", i, paths.length, `${songs(paths.length)} added to the queue`);
}
// i is an absolute position in context, after the playing track
export function insertInContext(i: number, paths: string[]) {
  snapshot();
  const was = ordered;
  ordered = null;
  player.context = [...player.context.slice(0, i), ...paths, ...player.context.slice(i)];
  added("context", i, paths.length, `${songs(paths.length)} added to Up next`, was);
}
export function moveInQueue(from: number, to: number) {
  snapshot();
  returned = 0;
  [player.queue] = moveItem(player.queue, -1, from, to);
}
// indexes are absolute positions in context; `at` follows the current track
export function moveInContext(from: number, to: number) {
  snapshot();
  ordered = null;
  [player.context, player.at] = moveItem(player.context, player.at, from, to);
}
// between "Next in queue" and "Up next", see moveBetween
export function moveAcross(from: Slot, to: Slot) {
  snapshot();
  returned = 0;
  if (from.list === "context" || to.list === "context") ordered = null;
  ({ context: player.context, queue: player.queue } = moveBetween(player, from, to));
}
export function removeFromQueue(i: number) {
  snapshot();
  returned = 0;
  player.queue = player.queue.filter((_, k) => k !== i);
}
// i is a position after the playing track, so `at` still points at it
export function removeFromContext(i: number) {
  snapshot();
  const path = player.context[i];
  player.context = player.context.filter((_, k) => k !== i);
  // or turning shuffle off would bring the song back
  const was = ordered?.indexOf(path) ?? -1;
  if (was >= 0) ordered = ordered!.filter((_, k) => k !== was);
}
export function clearQueue() {
  snapshot();
  returned = 0;
  player.queue = [];
}

// clears Previous too: it walks this same history
export function clearHistory() {
  snapshot();
  undo!.history = player.history;
  player.history = [];
  started = 0;
}

export function undoQueue() {
  if (!undo) return;
  hide("queue", "context");
  returned = 0;
  const current = player.context[player.at];
  // anything played since stays newest
  if (undo.history) player.history = [...undo.history, ...player.history];
  ({ context: player.context, queue: player.queue, ordered, shuffle: player.shuffle } = undo);
  player.at = player.context.indexOf(current);
  dropUndo();
}

// after the list ran out the audio thread is empty, so resume has nothing left: play the last track again
export function toggle() {
  if (player.state !== "stopped" || !now) return invoke(player.state === "playing" ? "pause" : "resume");
  const startAt = resumeAt;
  resumeAt = 0;
  return invoke("play", { path: now, startAt });
}
export const seek = (secs: number) => {
  // optimistic; Rust confirms on next tick
  player.pos = Math.max(0, secs);
  // nothing loaded yet (a restored session): play starts there instead
  if (player.state === "stopped" && now) resumeAt = player.pos;
  return invoke("seek", { secs });
};
export const setVolume = (vol: number) => {
  player.volume = vol;
  localStorage.setItem("volume", String(vol));
  invoke("set_volume", { vol });
};

export { fmt } from "$lib/queue";

// mute keeps the old level, so a second click restores it
let unmuted = 1;
export function toggleMute() {
  if (player.volume > 0) {
    unmuted = player.volume;
    setVolume(0);
  } else setVolume(unmuted);
}
const savedVolume = localStorage.getItem("volume");
if (savedVolume !== null) setVolume(+savedVolume);

// Resume where the app was closed: the track, its position and the lists come back paused, and play
// starts from there. Saved on every change; the position at most once a second.
type Session = Pick<typeof player, "track" | "pos" | "duration" | "context" | "at" | "queue" | "fromQueue" | "shuffle"> & {
  ordered: string[] | null;
};
try {
  const s: Session | null = JSON.parse(localStorage.getItem("session") ?? "null");
  if (s?.track) {
    ({ track: player.track, pos: player.pos, duration: player.duration, context: player.context, at: player.at } = s);
    ({ queue: player.queue, fromQueue: player.fromQueue, shuffle: player.shuffle, ordered } = s);
    now = s.track;
    resumeAt = s.pos;
  }
} catch {
  // a broken save only loses the session, never the app start
  localStorage.removeItem("session");
}
$effect.root(() => {
  // whole seconds, so the ~100 ms position ticks do not rewrite the lists each time
  const pos = $derived(Math.floor(player.pos));
  $effect(() => {
    const { track, duration, context, at, queue, fromQueue, shuffle } = player;
    const s: Session = { track, pos, duration, context, at, queue, fromQueue, shuffle, ordered };
    localStorage.setItem("session", JSON.stringify(s));
  });
});
