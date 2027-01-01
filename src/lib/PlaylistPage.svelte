<script lang="ts">
  import type { Track } from "$lib/library.svelte";
  import { FAVORITES, type Playlist } from "$lib/playlists.svelte";
  import { mosaicPaths } from "$lib/mosaic";
  import MosaicCover from "$lib/MosaicCover.svelte";
  import PageHeader from "$lib/PageHeader.svelte";
  import TrackTable from "$lib/TrackTable.svelte";
  import { collectionMenu } from "$lib/menu";

  let {
    playlist,
    tracks,
    durationText,
    kicker,
    renaming = $bindable(false),
    onplay,
    onshuffle,
    onrename,
    oneditrules,
    ondelete,
    onmenu,
    onmove,
    emptyTitle,
    emptyHint,
    emptyAction,
    mixedSources,
  }: {
    playlist: Playlist;
    tracks: Track[];
    durationText: string;
    kicker?: string;
    renaming?: boolean;
    onplay: () => void;
    onshuffle: () => void;
    onrename?: (name: string) => void;
    oneditrules?: () => void;
    ondelete?: () => void;
    onmenu?: (t: Track, index: number, selected?: Track[], rows?: number[]) => void;
    onmove?: (from: number, to: number) => void;
    emptyTitle?: string;
    emptyHint?: string;
    emptyAction?: { label: string; onclick: () => void };
    mixedSources?: boolean;
  } = $props();

  let smart = $derived(!!playlist.rules);
  let isFav = $derived(playlist.id === FAVORITES);
  let eyebrow = $derived(kicker ?? (isFav ? "Library" : smart ? "Smart playlist" : "Playlist"));
  let mosaic = $derived(mosaicPaths(tracks));
  let coverPath = $derived(mosaic[0] ?? null);
  let pin = $derived({ kind: "playlist" as const, id: playlist.id });

  let resolvedEmptyTitle = $derived(
    emptyTitle ?? (isFav ? "No favorites yet" : smart ? "No matching songs" : "This playlist is empty"),
  );
  let resolvedEmptyHint = $derived(
    emptyHint ??
      (isFav
        ? "Click the heart on any song to keep it here."
        : smart
          ? "Adjust the rules to include more of your library."
          : "Right-click any song and choose Add to playlist."),
  );
  let resolvedEmptyAction = $derived(
    emptyAction ?? (smart && oneditrules ? { label: "Edit rules", onclick: oneditrules } : undefined),
  );

  function openMoreMenu() {
    collectionMenu(
      pin,
      tracks.map((t) => t.path),
      undefined,
      {
        oneditrules: smart ? oneditrules : undefined,
        onrename: !smart && onrename ? () => (renaming = true) : undefined,
        ondelete,
      },
    );
  }

  function commitRename(input: HTMLInputElement) {
    // Esc already cancelled; this is the blur from removing the input
    if (!renaming) return;
    renaming = false;
    const name = input.value.trim();
    if (name && name !== playlist.name) onrename?.(name);
  }
</script>

<div class="page">
  <PageHeader
    title={playlist.name}
    {eyebrow}
    {coverPath}
    {pin}
    empty={!tracks.length}
    {onplay}
    {onshuffle}
    onmore={openMoreMenu}
    heading={renaming && onrename ? renameField : undefined}
  >
    {#snippet art()}
      <MosaicCover paths={mosaic} eager iconSize={48} />
    {/snippet}
    <p class="meta">
      {tracks.length}
      {tracks.length === 1 ? "song" : "songs"}{tracks.length ? ` · ${durationText}` : ""}
    </p>
  </PageHeader>

  <TrackTable
    {tracks}
    emptyTitle={resolvedEmptyTitle}
    emptyHint={resolvedEmptyHint}
    emptyAction={resolvedEmptyAction}
    {onmenu}
    {onmove}
    {mixedSources}
    listKey="playlist:{playlist.id}"
  />
</div>

{#snippet renameField()}
  <input
    class="rename"
    aria-label="Playlist name"
    value={playlist.name}
    {@attach (el: HTMLInputElement) => {
      el.focus();
      el.select();
    }}
    onkeydown={(e) => {
      if (e.key === "Enter") commitRename(e.currentTarget);
      if (e.key === "Escape") renaming = false;
    }}
    onblur={(e) => commitRename(e.currentTarget)}
  />
{/snippet}

<style>
  .page {
    container-type: inline-size;
    margin-top: -14px;
    min-width: 0;
  }
  .rename {
    width: 100%;
    max-width: 24rem;
    box-sizing: border-box;
    margin: 0 0 8px;
    padding: 4px 10px;
    border: 1px solid var(--control);
    border-radius: var(--radius-control);
    background: var(--ground);
    font-size: 24px;
    font-weight: 600;
  }
  .meta {
    margin: 0;
    font-size: 13px;
    color: var(--muted);
  }
</style>
