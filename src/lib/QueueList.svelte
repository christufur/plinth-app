<script lang="ts">
  import Shuffle from "@lucide/svelte/icons/shuffle";
  import Undo2 from "@lucide/svelte/icons/undo-2";
  import Play from "@lucide/svelte/icons/play";
  import GripVertical from "@lucide/svelte/icons/grip-vertical";
  import X from "@lucide/svelte/icons/x";
  import {
    player,
    playAt,
    playQueued,
    replay,
    moveInQueue,
    moveInContext,
    clearQueue,
    clearHistory,
    toggleShuffle,
    undoQueue,
    fmt,
  } from "$lib/player.svelte";
  import { library } from "$lib/library.svelte";
  import { add, addTracks } from "$lib/playlists.svelte";
  import { reorder } from "$lib/reorder";

  let {
    mode = "popover",
    autofocus = false,
  }: {
    mode?: "popover" | "panel";
    autofocus?: boolean;
  } = $props();

  let byPath = $derived(new Map(library.tracks.map((t) => [t.path, t])));
  const trackOf = (path: string) => byPath.get(path);
  const titleOf = (path: string) => trackOf(path)?.title ?? path.split(/[\\/]/).pop() ?? path;
  const durOf = (path: string) => {
    const s = trackOf(path)?.secs;
    return s ? fmt(s) : "—";
  };

  // what plays after the hand-made queue is empty
  let rest = $derived(player.context.slice(player.at + 1));
  // absolute context index of row k in the "next from list" section
  const abs = (k: number) => player.at + 1 + k;
  // "play all" on a big library queues thousands; only the first ones matter here
  const SHOWN = 100;

  function removeQueued(k: number) {
    player.queue = player.queue.filter((_, i) => i !== k);
  }
  function removeFromList(k: number) {
    const target = abs(k);
    // target is strictly after player.at, so player.at stays pointing at the playing track
    player.context = player.context.filter((_, i) => i !== target);
  }
  function saveAsPlaylist() {
    const id = add();
    if (id) addTracks(id, [...(player.track ? [player.track] : []), ...player.queue, ...rest]);
  }
</script>

<div class="queue-list" class:panel={mode === "panel"}>
  <header class="q-head">
    {#if mode === "popover"}
      <h2>Up next</h2>
    {:else}
      <span class="kicker">
        {#if player.queue.length + rest.length}
          Up next · <span class="mono">{player.queue.length + rest.length}</span>
        {:else}
          Up next
        {/if}
      </span>
    {/if}
    <div class="q-actions">
      <button
        type="button"
        class="icon q-icon"
        class:on={player.shuffle}
        aria-pressed={player.shuffle}
        aria-label="Shuffle"
        data-tip="Shuffle {player.shuffle ? 'on' : 'off'} (S)"
        data-tip-below={mode === "panel" ? "" : undefined}
        onclick={toggleShuffle}
        {@attach (el: HTMLButtonElement) => {
          if (autofocus) el.focus();
        }}
      >
        <Shuffle size={16} />
      </button>
      <button
        type="button"
        class="icon q-icon"
        aria-label="Undo last queue change"
        data-tip="Undo queue change"
        data-tip-end
        data-tip-below={mode === "panel" ? "" : undefined}
        disabled={!player.canUndo}
        onclick={undoQueue}
      >
        <Undo2 size={16} />
      </button>
    </div>
  </header>

  <!-- opens scrolled to the current track: scroll up for history, down for what's next -->
  <div class="lists">
    {#if player.history.length}
      <h3 class="with-action">
        <span>Recently played</span>
        <button type="button" class="link" onclick={clearHistory}>Clear</button>
      </h3>
      <ol>
        {#each player.history as path, k (k)}
          <li class="row-item">
            <button type="button" class="track past" onclick={() => replay(path)}>
              <span class="cell">{titleOf(path)}</span>
              <span class="dur">{durOf(path)}</span>
            </button>
          </li>
        {/each}
      </ol>
    {/if}

    {#if player.track}
      <h3>Now playing</h3>
      <p
        class="current"
        aria-current="true"
        {@attach (el: HTMLElement) => {
          // put the "Now playing" heading at the top of the scroll box
          const box = el.parentElement;
          const prev = el.previousElementSibling;
          if (box && prev) {
            box.scrollTop = prev.getBoundingClientRect().top - box.getBoundingClientRect().top;
          }
        }}
      >
        <span class="mark"><Play size={13} fill="currentColor" /></span>
        <span class="cell current-title">{titleOf(player.track)}</span>
        <span class="dur">{durOf(player.track)}</span>
      </p>
    {/if}

    {#if player.queue.length}
      <h3>Next in queue</h3>
      <!-- keyed by index: the same song can be queued twice -->
      <ol>
        {#each player.queue.slice(0, SHOWN) as path, k (k)}
          <li class="row-item" data-item={k}>
            <button
              type="button"
              class="handle"
              aria-label="Move {titleOf(path)} (Alt+Up/Down)"
              use:reorder={{ index: k, count: player.queue.length, onmove: moveInQueue }}
            >
              <GripVertical size={15} />
            </button>
            <button type="button" class="track" onclick={() => playQueued(k)}>
              <span class="cell">{titleOf(path)}</span>
              <span class="dur">{durOf(path)}</span>
            </button>
            <button
              type="button"
              class="remove"
              aria-label="Remove {titleOf(path)} from queue"
              onclick={() => removeQueued(k)}
            >
              <X size={14} />
            </button>
          </li>
        {/each}
      </ol>
      {#if player.queue.length > SHOWN}<p class="empty">+{player.queue.length - SHOWN} more</p>{/if}
    {/if}

    {#if rest.length}
      <h3>Next from list</h3>
      <ol>
        {#each rest.slice(0, SHOWN) as path, k (k)}
          <li class="row-item" data-item={k}>
            <button
              type="button"
              class="handle"
              aria-label="Move {titleOf(path)} (Alt+Up/Down)"
              use:reorder={{ index: k, count: rest.length, onmove: (f, t) => moveInContext(abs(f), abs(t)) }}
            >
              <GripVertical size={15} />
            </button>
            <button type="button" class="track" onclick={() => playAt(abs(k))}>
              <span class="cell">{titleOf(path)}</span>
              <span class="dur">{durOf(path)}</span>
            </button>
            <button
              type="button"
              class="remove"
              aria-label="Remove {titleOf(path)} from up next"
              onclick={() => removeFromList(k)}
            >
              <X size={14} />
            </button>
          </li>
        {/each}
      </ol>
      {#if rest.length > SHOWN}<p class="empty">+{rest.length - SHOWN} more</p>{/if}
    {/if}

    {#if !player.queue.length && !rest.length}
      <p class="empty">
        Nothing up next.
        <span class="hint">Play a song from a list to fill the queue, or right-click a track → Add to queue.</span>
      </p>
    {/if}
  </div>

  <footer class="q-foot">
    <button type="button" class="link" onclick={clearQueue} disabled={!player.queue.length}>Clear queue</button>
    <button
      type="button"
      class="link"
      onclick={saveAsPlaylist}
      disabled={!player.track && !player.queue.length && !rest.length}
    >
      Save as playlist
    </button>
  </footer>
</div>

<style>
  .queue-list {
    display: flex;
    flex-direction: column;
    min-height: 0;
    height: 100%;
  }
  .q-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 12px 12px 8px 18px;
    flex: none;
  }
  .panel .q-head {
    padding: 0 0 12px;
    border-bottom: 1px solid var(--rule);
  }
  h2 {
    flex: 1;
    font-size: 15px;
    font-weight: 600;
  }
  .kicker {
    font-family: var(--font-num);
    font-size: 11px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--faint);
  }
  .mono {
    font-family: var(--font-num);
  }
  .q-actions {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .q-icon {
    width: 30px;
    height: 30px;
  }
  .lists {
    flex: 1;
    min-height: 0;
    padding: 0 8px 8px;
    overflow: auto;
  }
  .panel .lists {
    padding: 4px 0 12px;
  }
  .with-action {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
  }
  h3 {
    margin: 14px 10px 4px;
    font-size: var(--fs-small);
    font-weight: 500;
    color: var(--faint);
  }
  .panel h3 {
    margin: 16px 4px 6px;
  }
  ol {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .row-item,
  .current {
    margin: 0;
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: var(--row-h);
    border-radius: var(--radius-row);
  }
  .row-item:hover {
    background: var(--surface);
  }
  .queue-list:not(.panel) .row-item:hover {
    background: var(--raised);
  }
  .current {
    padding-right: 10px;
    background: var(--accent-tint);
    font-weight: 500;
  }
  .current-title {
    flex: 1;
    min-width: 0;
    color: var(--accent);
  }
  .mark {
    display: grid;
    place-items: center;
    flex: none;
    width: 28px;
    color: var(--accent);
  }
  .handle {
    all: unset;
    display: grid;
    place-items: center;
    flex: none;
    width: 28px;
    height: 28px;
    cursor: grab;
    color: var(--faint);
    /* keep pointer drags from scrolling the list */
    touch-action: none;
    user-select: none;
    border-radius: var(--radius-small);
  }
  .handle:hover {
    color: var(--text);
  }
  .handle:focus-visible {
    outline: 2px solid var(--accent);
  }
  .track {
    all: unset;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 6px 6px;
    border-radius: var(--radius-row);
    cursor: pointer;
    color: var(--text);
  }
  .track.past {
    padding-left: 32px;
    color: var(--faint);
  }
  .track:focus-visible {
    outline: 2px solid var(--accent);
  }
  .dur {
    flex: none;
    font-family: var(--font-num);
    font-size: var(--fs-small);
    color: var(--faint);
  }
  .remove {
    all: unset;
    display: grid;
    place-items: center;
    flex: none;
    width: 26px;
    height: 26px;
    margin-right: 4px;
    border-radius: var(--radius-small);
    color: var(--faint);
    cursor: pointer;
    opacity: 0;
    transition: opacity 120ms ease;
  }
  .row-item:hover .remove,
  .row-item:focus-within .remove,
  .remove:focus-visible {
    opacity: 1;
  }
  .remove:hover {
    color: var(--text);
    background: var(--raised);
  }
  .remove:focus-visible {
    outline: 2px solid var(--accent);
  }
  .empty {
    padding: 10px 10px;
    color: var(--muted);
  }
  .panel .empty {
    padding: 12px 4px;
  }
  /* the second line only explains how the queue fills, so it sits back from "Nothing up next." */
  .hint {
    display: block;
    margin-top: 4px;
    color: var(--faint);
    font-size: var(--fs-small);
  }
  .q-foot {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 10px 18px;
    border-top: 1px solid var(--rule);
    flex: none;
  }
  .panel .q-foot {
    padding: 10px 0 14px;
  }
  .link {
    all: unset;
    font-size: var(--fs-small);
    color: var(--muted);
    cursor: pointer;
    border-radius: var(--radius-small);
  }
  .link:hover:not(:disabled) {
    color: var(--text);
  }
  .link:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .link:disabled {
    opacity: 0.4;
    cursor: default;
  }
  @media (prefers-reduced-motion: reduce) {
    .remove {
      transition: none;
    }
  }
</style>
