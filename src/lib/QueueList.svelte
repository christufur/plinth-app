<script lang="ts">
  import Shuffle from "@lucide/svelte/icons/shuffle";
  import Undo2 from "@lucide/svelte/icons/undo-2";
  import GripVertical from "@lucide/svelte/icons/grip-vertical";
  import X from "@lucide/svelte/icons/x";
  import {
    player,
    playAt,
    playQueued,
    replay,
    moveInQueue,
    moveInContext,
    moveAcross,
    removeFromQueue,
    removeFromContext,
    clearQueue,
    clearHistory,
    toggleShuffle,
    undoQueue,
    fmt,
  } from "$lib/player.svelte";
  import { artistOf, library } from "$lib/library.svelte";
  import { add, addTracks, allPlaylists } from "$lib/playlists.svelte";
  import { listName, type Slot } from "$lib/queue";
  import { go } from "$lib/nav.svelte";
  import { tick } from "svelte";
  import { reorder } from "$lib/reorder";
  import Cover from "$lib/Cover.svelte";
  import State from "$lib/State.svelte";

  // both places that show the queue pass this; there is only the one form now
  let {}: { mode?: "panel" } = $props();

  let byPath = $derived(new Map(library.tracks.map((t) => [t.path, t])));
  const trackOf = (path: string) => byPath.get(path);
  const titleOf = (path: string) => trackOf(path)?.title ?? path.split(/[\\/]/).pop() ?? path;

  // what plays after the hand-made queue is empty
  let rest = $derived(player.context.slice(player.at + 1));
  // absolute context index of row k in the "next from list" section
  const abs = (k: number) => player.at + 1 + k;
  // "play all" on a big library queues thousands; only the first ones matter here
  const SHOWN = 100;
  let from = $derived(rest.length ? listName(player.context, trackOf, allPlaylists()) : null);

  // the list a row is being dragged from, so the other one can offer a place even when it is empty
  let dragging = $state<Slot["list"] | null>(null);
  // the song as it was picked up: the rows are keyed by index, so their own values move on when a song ends
  let picked: { slot: Slot; path: string; queued: number } | null = null;

  function dropOn(target: HTMLElement, after: boolean) {
    if (!picked) return;
    const { slot, path, queued } = picked;
    // playback takes songs from the front of the queue
    const from: Slot = slot.list === "queue" ? { list: "queue", i: slot.i - (queued - player.queue.length) } : slot;
    // it began to play, or the list changed: nothing to move any more
    if (player[from.list][from.i] !== path || (from.list === "context" && from.i <= player.at)) return;
    const [list, k] = (target.dataset.before ?? target.dataset.at!).split(":");
    const to: Slot =
      list === "now" ? { list: "queue", i: 0 } : { list: list === "q" ? "queue" : "context", i: Number(k) + (after ? 1 : 0) };
    // put back where it was
    if (to.list === from.list && (to.i === from.i || to.i === from.i + 1)) return;
    moveAcross(from, to);
  }
  // Alt+↓ under the last queued song goes to the top of the list, Alt+↑ above it to the end of the queue
  async function cross(from: Slot, dir: -1 | 1, box: Element | null) {
    if (from.list === "queue" ? dir < 0 : dir > 0) return;
    const to: Slot = from.list === "queue" ? { list: "context", i: player.at + 1 } : { list: "queue", i: player.queue.length };
    moveAcross(from, to);
    await tick();
    const at = to.list === "queue" ? `q:${to.i}` : `c:${to.i}`;
    box?.querySelector<HTMLElement>(`[data-at="${at}"] .handle`)?.focus();
  }

  function saveAsPlaylist() {
    const id = add();
    if (id) addTracks(id, [...(player.track ? [player.track] : []), ...player.queue, ...rest]);
  }
</script>

{#snippet song(path: string)}
  {@const t = trackOf(path)}
  <span class="art"><Cover {path} iconSize={16} /></span>
  <span class="names">
    <span class="cell name">{titleOf(path)}</span>
    {#if t}<span class="cell by">{artistOf(t)}</span>{/if}
  </span>
  <span class="dur">{t?.secs ? fmt(t.secs) : ""}</span>
{/snippet}

<!-- a second click of a double click must not play the row that moved up under the pointer -->
{#snippet row(path: string, k: number, count: number, where: string, onplay: () => void, onmove: (f: number, t: number) => void, onremove: () => void)}
  {@const slot: Slot = where === "queue" ? { list: "queue", i: k } : { list: "context", i: abs(k) }}
  <li class="row-item" data-item={k} data-at="{where === 'queue' ? 'q' : 'c'}:{slot.i}">
    <button
      type="button"
      class="handle"
      aria-label="Move {titleOf(path)} (Alt+Up/Down)"
      use:reorder={{
        index: k,
        count,
        onmove,
        onto: dropOn,
        onedge: (dir) => cross(slot, dir, document.activeElement?.closest(".lists") ?? null),
        ondrag: (on) => {
          dragging = on ? slot.list : null;
          if (on) picked = { slot, path, queued: player.queue.length };
        },
      }}
    >
      <GripVertical size={14} />
    </button>
    <button type="button" class="track" onclick={(e) => e.detail < 2 && onplay()}>
      {@render song(path)}
    </button>
    <button type="button" class="remove" aria-label="Remove {titleOf(path)} from {where}" onclick={onremove}>
      <X size={14} />
    </button>
  </li>
{/snippet}

<!-- a drop on a heading puts the song at the top of its list -->
{#snippet head(title: string, actions: boolean, before: string)}
  <div class="head-row" data-before={before}>
    <h3 class="cell" {title}>{title}</h3>
    {#if actions}
      <button
        type="button"
        class="icon q-icon"
        class:on={player.shuffle}
        aria-pressed={player.shuffle}
        aria-label="Shuffle"
        data-tip="Shuffle {player.shuffle ? 'on' : 'off'} (S)"
        data-tip-end
        onclick={toggleShuffle}
      >
        <Shuffle size={16} />
      </button>
      <button
        type="button"
        class="icon q-icon"
        aria-label="Undo last queue change"
        data-tip="Undo queue change"
        data-tip-end
        disabled={!player.canUndo}
        onclick={undoQueue}
      >
        <Undo2 size={16} />
      </button>
    {/if}
  </div>
{/snippet}

<div class="queue-list">
  <!-- opens scrolled to the current track: scroll up for history, down for what's next -->
  <div class="lists" data-drop="queue">
    {#if player.history.length}
      <div class="head-row">
        <h3>Recently played</h3>
        <button type="button" class="link" onclick={clearHistory}>Clear</button>
      </div>
      <ol>
        {#each player.history as path, k (k)}
          <li class="row-item past" data-at="past">
            <button type="button" class="track" onclick={(e) => e.detail < 2 && replay(path)}>
              {@render song(path)}
            </button>
          </li>
        {/each}
      </ol>
    {/if}

    {#if player.track}
      <div
        class="head-row"
        {@attach (el: HTMLElement) => {
          // put the "Now playing" heading at the top of the scroll box
          const box = el.parentElement;
          if (box) box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top;
        }}
      >
        <h3>Now playing</h3>
      </div>
      <p class="row-item current" aria-current="true" data-at="now">
        <span class="track">{@render song(player.track)}</span>
      </p>
    {/if}

    {#if dragging === "context" && !player.queue.length}
      <p class="slot" data-before="q:0">Drop here to play next</p>
    {/if}

    {#if player.queue.length}
      {@render head("Next in queue", !rest.length, "q:0")}
      <!-- keyed by index: the same song can be queued twice -->
      <ol>
        {#each player.queue.slice(0, SHOWN) as path, k (k)}
          {@render row(path, k, player.queue.length, "queue", () => playQueued(k), moveInQueue, () => removeFromQueue(k))}
        {/each}
      </ol>
      {#if player.queue.length > SHOWN}<p class="empty">+{player.queue.length - SHOWN} more</p>{/if}
    {/if}

    {#if rest.length}
      {@render head(from ? `Up next from ${from}` : "Up next", true, `c:${player.at + 1}`)}
      <ol>
        {#each rest.slice(0, SHOWN) as path, k (k)}
          {@render row(path, k, rest.length, "up next", () => playAt(abs(k)), (f, t) => moveInContext(abs(f), abs(t)), () =>
            removeFromContext(abs(k)),
          )}
        {/each}
      </ol>
      {#if rest.length > SHOWN}<p class="empty">+{rest.length - SHOWN} more</p>{/if}
    {/if}

    {#if dragging === "queue" && !rest.length}
      <p class="slot" data-before="c:{player.at + 1}">Drop here to play after the queue</p>
    {/if}

    {#if !player.queue.length && !rest.length}
      {@render head("Up next", true, "q:0")}
      <State text="Play a song, or right-click one and choose Add to queue." action={{ label: "Browse albums", onclick: () => go("albums") }} />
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
  .lists {
    flex: 1;
    min-height: 0;
    padding: 0 0 12px;
    overflow: auto;
  }
  .head-row {
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: 32px;
    margin-top: 8px;
    padding-left: 4px;
  }
  h3 {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-small);
    font-weight: 600;
    color: var(--muted);
  }
  .q-icon {
    width: 32px;
    height: 32px;
  }
  ol {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .row-item {
    position: relative;
    display: flex;
    align-items: center;
    height: 48px;
    margin: 0;
    border-radius: var(--radius-row);
  }
  .row-item:not(.current):hover {
    background: color-mix(in srgb, var(--text) 7%, transparent);
  }
  /* a plate and a bold title, so the playing row reads apart from hover without colour */
  .current {
    background: var(--accent-tint);
  }
  .current .name {
    color: var(--accent);
    font-weight: 600;
  }
  /* the handle's room is kept on every row, so covers line up */
  .current,
  .past {
    padding-left: 18px;
  }
  .handle {
    all: unset;
    display: grid;
    place-items: center;
    flex: none;
    width: 18px;
    height: 32px;
    cursor: grab;
    color: var(--muted);
    /* keep pointer drags from scrolling the list */
    touch-action: none;
    user-select: none;
    border-radius: var(--radius-small);
    opacity: 0;
    transition: opacity 120ms ease-out;
  }
  .track {
    all: unset;
    box-sizing: border-box;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 10px;
    height: 100%;
    padding: 0 8px 0 4px;
    border-radius: var(--radius-row);
    color: var(--text);
  }
  button.track {
    cursor: pointer;
  }
  .handle:focus-visible,
  .track:focus-visible,
  .remove:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .art {
    flex: none;
    width: 36px;
  }
  .names {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
    line-height: 1.35;
  }
  .by {
    font-size: var(--fs-small);
    color: var(--muted);
  }
  .past .names {
    opacity: 0.75;
  }
  .dur {
    flex: none;
    font-variant-numeric: tabular-nums;
    font-size: var(--fs-small);
    color: var(--muted);
  }
  /* over the time, so the row needs no empty column for it */
  .remove {
    all: unset;
    position: absolute;
    right: 2px;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: var(--radius-control);
    color: var(--muted);
    cursor: pointer;
    opacity: 0;
    transition: opacity 120ms ease-out;
  }
  .remove:hover {
    color: var(--text);
    background: var(--raised);
  }
  .remove:active {
    transform: scale(0.97);
  }
  .row-item:hover :is(.handle, .remove),
  .row-item:focus-within :is(.handle, .remove) {
    opacity: 1;
  }
  .row-item:not(.past, .current):is(:hover, :focus-within) .dur {
    opacity: 0;
  }
  @media (hover: none) {
    .handle,
    .remove {
      opacity: 1;
    }
    .remove {
      position: static;
      flex: none;
    }
    .row-item .dur {
      opacity: 1 !important;
    }
  }
  .empty {
    padding: 8px 4px;
    color: var(--muted);
  }
  .slot {
    margin: 8px 0 0;
    padding: 14px 8px;
    border: 1px dashed var(--control);
    border-radius: var(--radius-row);
    font-size: var(--fs-small);
    text-align: center;
    color: var(--muted);
  }
  .q-foot {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 10px 0 14px;
    border-top: 1px solid var(--rule);
    flex: none;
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
    .handle,
    .remove {
      transition: none;
    }
  }
</style>
