import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { library } from "$lib/library.svelte";
import { online } from "$lib/online.svelte";
import { errorMessage } from "$lib/settings";
import {
  listenMetaOf,
  tokenInputError,
  type ListenBrainzStatus,
  type ListenMeta,
} from "$lib/listenbrainz";

export const listenbrainz = $state({
  connected: false,
  userName: null as string | null,
  authFailed: false,
  queued: 0,
  connecting: false,
  disconnecting: false,
  error: null as string | null,
});

function applyStatus(status: ListenBrainzStatus | null | undefined) {
  if (!status) return;
  listenbrainz.connected = Boolean(status.connected);
  listenbrainz.userName = status.userName ?? null;
  listenbrainz.authFailed = Boolean(status.authFailed);
  listenbrainz.queued = typeof status.queued === "number" ? status.queued : 0;
}

export async function refreshListenBrainz(): Promise<void> {
  try {
    const status = await invoke<ListenBrainzStatus>("listenbrainz_status");
    applyStatus(status);
  } catch {
    // Keep default disconnected state outside Tauri or if unavailable.
  }
}

export async function connectListenBrainz(rawToken: string): Promise<boolean> {
  const inputError = tokenInputError(rawToken, online.enabled);
  if (inputError) {
    listenbrainz.error = inputError;
    return false;
  }
  listenbrainz.connecting = true;
  listenbrainz.error = null;
  try {
    const status = await invoke<ListenBrainzStatus>("listenbrainz_connect", {
      token: rawToken.trim(),
      online: online.enabled,
    });
    applyStatus(status);
    return true;
  } catch (err) {
    listenbrainz.error = errorMessage(
      err,
      "Could not reach ListenBrainz. Check your internet connection and try again.",
    );
    return false;
  } finally {
    listenbrainz.connecting = false;
  }
}

export async function disconnectListenBrainz(): Promise<void> {
  listenbrainz.disconnecting = true;
  listenbrainz.error = null;
  try {
    const status = await invoke<ListenBrainzStatus>("listenbrainz_disconnect");
    applyStatus(status);
  } catch (err) {
    listenbrainz.error = errorMessage(err, "Could not disconnect ListenBrainz. Try again.");
  } finally {
    listenbrainz.disconnecting = false;
  }
}

export function playMetadataFor(path: string): ListenMeta | null {
  return listenMetaOf(library.tracks.find((x) => x.path === path));
}

export function notifyPlayingNow(path: string): void {
  const meta = playMetadataFor(path);
  if (!meta) return;
  invoke("listenbrainz_playing_now", meta).catch(() => {});
}

if (typeof window !== "undefined") {
  void refreshListenBrainz();
  listen<ListenBrainzStatus>("listenbrainz_status", (e) => {
    applyStatus(e.payload);
  }).catch(() => {});
  // Keep Rust in sync with the Online lookups switch at launch and whenever it changes.
  $effect.root(() => {
    $effect(() => {
      const enabled = online.enabled;
      invoke("listenbrainz_set_online", { enabled }).catch(() => {});
    });
  });
}
