// Pure ListenBrainz metadata and validation helpers (no runes or Tauri imports).

export const LISTENBRAINZ_SETTINGS_URL = "https://listenbrainz.org/settings/";

export type ListenBrainzStatus = {
  connected: boolean;
  userName: string | null;
  authFailed: boolean;
  queued: number;
};

export type ListenMeta = {
  title: string;
  artist: string;
  album: string | null;
  secs: number | null;
};

export type ListenTrackLike = {
  title: string;
  artist: string | null;
  album_artist: string | null;
  album: string | null;
  secs: number;
};

// Keep only title, artist, album and length; never forward paths, Apple IDs or other identifiers.
export function listenMetaOf(track: ListenTrackLike | undefined): ListenMeta | null {
  if (!track) return null;
  const title = track.title.trim();
  const artist = (track.artist ?? track.album_artist ?? "").trim();
  if (!title || !artist) return null;
  const album = track.album?.trim() || null;
  const secs = Number.isFinite(track.secs) && track.secs > 0 ? track.secs : null;
  return { title, artist, album, secs };
}

export function tokenInputError(rawToken: string, onlineEnabled: boolean): string | null {
  if (!rawToken.trim()) {
    return "Paste your user token from listenbrainz.org/settings.";
  }
  if (!onlineEnabled) {
    return "Online lookups are off. Turn on Online lookups above to connect to ListenBrainz.";
  }
  return null;
}
