<script lang="ts">
  import { ask } from "@tauri-apps/plugin-dialog";
  import type { Track } from "$lib/library.svelte";
  import { recentTracks } from "$lib/history";
  import { clearPlays, history } from "$lib/history.svelte";
  import { go } from "$lib/nav.svelte";
  import TrackTable from "$lib/TrackTable.svelte";

  let {
    byPath,
    onmenu,
    mixedSources,
  }: {
    byPath: Map<string, Track>;
    onmenu?: (t: Track, index: number) => void;
    mixedSources?: boolean;
  } = $props();

  let recents = $derived(recentTracks(history.plays, byPath));
  let tracks = $derived(recents.map((r) => r.track));

  async function clearHistory() {
    const ok = await ask("Clear play history? Play counts and Recents will be empty.", {
      title: "Clear history",
      kind: "warning",
    });
    if (!ok) return;
    await clearPlays();
  }
</script>

<div class="page-head">
  <div>
    <h1 class="page-title">Recently played</h1>
    <p class="page-sub">
      {tracks.length}
      {tracks.length === 1 ? "song" : "songs"}
    </p>
  </div>
  <div class="actions">
    <button type="button" class="btn" onclick={() => go("listening")}>Your listening</button>
    <button type="button" class="btn danger" onclick={clearHistory} disabled={!history.plays.length}>Clear history</button>
  </div>
</div>

{#if history.error}
  <p class="error" role="alert">Play history has a problem: {history.error}</p>
{/if}

{#if tracks.length}
  <TrackTable {tracks} {onmenu} {mixedSources} showPlayed listKey="recents" />
{:else}
  <div class="nothing">
    <p>No songs played yet.</p>
    <p class="hint">Play a song and it shows here.</p>
    <button type="button" class="btn" onclick={() => go("albums")}>Browse albums</button>
  </div>
{/if}

<style>
  .page-head {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px 16px;
    margin-bottom: 20px;
  }
  .page-title {
    font-size: clamp(24px, 3vw, 30px);
    font-weight: var(--display-weight, 700);
    letter-spacing: var(--display-tracking, -0.025em);
    line-height: 1.15;
    color: var(--text);
  }
  .page-sub {
    margin: 4px 0 0;
    font-size: 12.5px;
    color: var(--muted);
  }
  .error {
    margin: 0 0 12px;
    font-size: var(--fs-small);
    color: var(--negative);
  }
  .nothing {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
  }
  .nothing p {
    margin: 0;
  }
  .hint {
    color: var(--muted);
  }
  .nothing .btn {
    margin-top: 12px;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
</style>
