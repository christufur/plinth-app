// @ts-expect-error bun's built-in test module; run with `bun test` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
import {
  AUDIO_STORAGE_KEY,
  CROSSFADE_DEFAULT,
  CROSSFADE_MAX,
  CROSSFADE_MIN,
  clampCrossfadeSecs,
  crossfadeSecsFor,
  defaultCrossfadeState,
  loadAudioObject,
  parseCrossfade,
  preloadLeadSecs,
  saveAudioObject,
  type AudioStorage,
  type CrossfadeTrack,
} from "./crossfade";

function memStorage(initial: Record<string, string> = {}): AudioStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
    removeItem: (k: string) => {
      data.delete(k);
    },
  };
}

const track = (
  path: string,
  album: string | null,
  artist: string | null,
  album_artist: string | null = null,
): CrossfadeTrack => ({ path, album, artist, album_artist });

describe("crossfade per-song decision", () => {
  const on6 = { enabled: true, secs: 6 };
  const off6 = { enabled: false, secs: 6 };

  test("stays gapless when crossfade is off", () => {
    const a = track("/music/a.flac", "Album A", "Artist A");
    const b = track("/music/b.flac", "Album B", "Artist B");
    expect(crossfadeSecsFor(a.path, b.path, a, b, "list", off6)).toBe(0);
  });

  test("crossfades local songs from different albums", () => {
    const a = track("/music/a.flac", "Album A", "Artist A");
    const b = track("/music/b.flac", "Album B", "Artist A");
    expect(crossfadeSecsFor(a.path, b.path, a, b, "list", on6)).toBe(6);
    expect(crossfadeSecsFor(a.path, b.path, a, b, "queue", { enabled: true, secs: 10 })).toBe(10);
    expect(crossfadeSecsFor(a.path, b.path, a, b, "wrap", { enabled: true, secs: 1 })).toBe(1);
  });

  test("keeps consecutive songs on the same album gapless", () => {
    const a = track("/music/01.flac", "Dark Side", "Pink Floyd");
    const b = track("/music/02.flac", "Dark Side", "Pink Floyd");
    expect(crossfadeSecsFor(a.path, b.path, a, b, "list", on6)).toBe(0);
    expect(crossfadeSecsFor(a.path, b.path, a, b, "queue", on6)).toBe(0);
  });

  test("keeps compilations with the same album_artist and album gapless", () => {
    const a = track("/music/01.mp3", "Now 99", "Singer One", "Various Artists");
    const b = track("/music/02.mp3", "Now 99", "Singer Two", "Various Artists");
    expect(crossfadeSecsFor(a.path, b.path, a, b, "list", on6)).toBe(0);
  });

  test("crossfades same album title when the artist differs", () => {
    const a = track("/music/a.mp3", "Greatest Hits", "Artist One");
    const b = track("/music/b.mp3", "Greatest Hits", "Artist Two");
    expect(crossfadeSecsFor(a.path, b.path, a, b, "list", on6)).toBe(6);
  });

  test("crossfades untagged songs that have no album tag", () => {
    const a = track("/music/dl1.m4a", null, "Artist One");
    const b = track("/music/dl2.m4a", null, "Artist One");
    const c = track("/music/01.flac", "Album A", "Artist One");
    expect(crossfadeSecsFor(a.path, b.path, a, b, "list", on6)).toBe(6);
    expect(crossfadeSecsFor(a.path, c.path, a, c, "list", on6)).toBe(6);
    expect(crossfadeSecsFor("/music/x.mp3", "/music/y.mp3", undefined, undefined, "list", on6)).toBe(6);
  });

  test("keeps repeat-one gapless", () => {
    const a = track("/music/single.mp3", null, "Artist");
    expect(crossfadeSecsFor(a.path, a.path, a, a, "same", on6)).toBe(0);
  });

  test("never crossfades to or from Apple Music", () => {
    const local = track("/music/a.flac", "Album A", "Artist A");
    const apple = track("apple:12345", "Album B", "Artist B");
    expect(crossfadeSecsFor(local.path, apple.path, local, apple, "list", on6)).toBe(0);
    expect(crossfadeSecsFor(apple.path, local.path, apple, local, "list", on6)).toBe(0);
    expect(crossfadeSecsFor(apple.path, "apple:99999", apple, undefined, "list", on6)).toBe(0);
  });

  test("handles missing paths and clamps out-of-range fade settings", () => {
    const a = track("/music/a.flac", "Album A", "Artist A");
    const b = track("/music/b.flac", "Album B", "Artist B");
    expect(crossfadeSecsFor(null, b.path, null, b, "list", on6)).toBe(0);
    expect(crossfadeSecsFor(a.path, null, a, null, "list", on6)).toBe(0);
    expect(crossfadeSecsFor(a.path, b.path, a, b, "list", { enabled: true, secs: 99 })).toBe(CROSSFADE_MAX);
    expect(crossfadeSecsFor(a.path, b.path, a, b, "list", { enabled: true, secs: 0 })).toBe(CROSSFADE_MIN);
    expect(crossfadeSecsFor(a.path, b.path, a, b, "list", { enabled: true, secs: Number.NaN })).toBe(
      CROSSFADE_DEFAULT,
    );
  });

  test("preloadLeadSecs gives extra headroom for longer crossfades", () => {
    expect(preloadLeadSecs({ enabled: false, secs: 12 })).toBe(5);
    expect(preloadLeadSecs({ enabled: true, secs: 1 })).toBe(5);
    expect(preloadLeadSecs({ enabled: true, secs: 6 })).toBe(9);
    expect(preloadLeadSecs({ enabled: true, secs: 12 })).toBe(15);
  });
});

describe("crossfade setting persistence", () => {
  test("clamps and parses valid and bad crossfade values", () => {
    expect(defaultCrossfadeState()).toEqual({ enabled: false, secs: 6 });
    expect(clampCrossfadeSecs(6)).toBe(6);
    expect(clampCrossfadeSecs(0)).toBe(1);
    expect(clampCrossfadeSecs(-10)).toBe(1);
    expect(clampCrossfadeSecs(25)).toBe(12);
    expect(clampCrossfadeSecs(4.6)).toBe(5);
    expect(clampCrossfadeSecs(Number.NaN)).toBe(6);
    expect(clampCrossfadeSecs(Number.POSITIVE_INFINITY)).toBe(6);

    expect(parseCrossfade(undefined)).toEqual({ enabled: false, secs: 6 });
    expect(parseCrossfade(null)).toEqual({ enabled: false, secs: 6 });
    expect(parseCrossfade("on")).toEqual({ enabled: false, secs: 6 });
    expect(parseCrossfade([true, 8])).toEqual({ enabled: false, secs: 6 });
    expect(parseCrossfade({ enabled: "true", secs: "8" })).toEqual({ enabled: false, secs: 6 });
    expect(parseCrossfade({ enabled: true, secs: -2 })).toEqual({ enabled: true, secs: 1 });
    expect(parseCrossfade({ enabled: true, secs: 42 })).toEqual({ enabled: true, secs: 12 });
    expect(parseCrossfade({ enabled: true, secs: Number.NaN })).toEqual({ enabled: true, secs: 6 });
    expect(parseCrossfade({ enabled: true, secs: 9 })).toEqual({ enabled: true, secs: 9 });
  });

  test("round-trips inside the existing audio localStorage object", () => {
    const store = memStorage();
    saveAudioObject(store, {
      eq: { enabled: true, preamp: -2, autoPreamp: true, gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
      replaygain: { mode: "album", preamp: 0 },
      crossfade: { enabled: true, secs: 8 },
      device: "alsa:usb",
    });

    const loaded = loadAudioObject(store);
    expect(loaded).not.toBeNull();
    expect(loaded!.device).toBe("alsa:usb");
    expect((loaded!.replaygain as { mode: string }).mode).toBe("album");
    expect(parseCrossfade(loaded!.crossfade)).toEqual({ enabled: true, secs: 8 });
  });

  test("defaults cleanly for older audio objects without crossfade or corrupt JSON", () => {
    const older = memStorage({
      [AUDIO_STORAGE_KEY]: JSON.stringify({ replaygain: { mode: "track", preamp: 1 }, device: null }),
    });
    const loadedOlder = loadAudioObject(older);
    expect(loadedOlder).not.toBeNull();
    expect(parseCrossfade(loadedOlder!.crossfade)).toEqual({ enabled: false, secs: 6 });

    const badFields = memStorage({
      [AUDIO_STORAGE_KEY]: JSON.stringify({ crossfade: { enabled: 1, secs: 999 } }),
    });
    expect(parseCrossfade(loadAudioObject(badFields)?.crossfade)).toEqual({ enabled: false, secs: 12 });

    const broken = memStorage({ [AUDIO_STORAGE_KEY]: "{not json" });
    expect(loadAudioObject(broken)).toBeNull();
    expect(broken.data.has(AUDIO_STORAGE_KEY)).toBe(false);

    const arrayJson = memStorage({ [AUDIO_STORAGE_KEY]: "[]" });
    expect(loadAudioObject(arrayJson)).toBeNull();
  });
});
