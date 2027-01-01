<script lang="ts">
  import { onDestroy } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import AlertCircle from "@lucide/svelte/icons/alert-circle";
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import Heart from "@lucide/svelte/icons/heart";
  import ImageIcon from "@lucide/svelte/icons/image";
  import Maximize2 from "@lucide/svelte/icons/maximize-2";
  import Minimize2 from "@lucide/svelte/icons/minimize-2";
  import PictureInPicture2 from "@lucide/svelte/icons/picture-in-picture-2";
  import X from "@lucide/svelte/icons/x";
  import { player, fmt, upcoming } from "$lib/player.svelte";
  import { library, type Track } from "$lib/library.svelte";
  import { nowCover } from "$lib/popout.svelte";
  import { isApple } from "$lib/source";
  import { isFavorite, toggleFavorite } from "$lib/playlists.svelte";
  import { playbackError, dismissPlaybackError } from "$lib/playbackError.svelte";
  import { ambientEnabled } from "$lib/ambient";
  import Ambient from "$lib/Ambient.svelte";
  import Visualizer from "$lib/Visualizer.svelte";
  import { nowVisualizer } from "$lib/nowVisualizer.svelte";
  import Lyrics from "$lib/Lyrics.svelte";
  import QueueList from "$lib/QueueList.svelte";
  import SeekBar from "$lib/SeekBar.svelte";
  import { arrive, linger, pop } from "$lib/motion";
  import Transport from "$lib/Transport.svelte";
  import VolumeControl from "$lib/VolumeControl.svelte";

  let { onback, onopen }: { onback: () => void; onopen: (t: Track, kind: "albums" | "artists") => void } = $props();

  type Tab = "lyrics" | "queue";
  let tab = $state<Tab>("lyrics");
  let lyricsTabEl = $state<HTMLButtonElement | null>(null);
  let queueTabEl = $state<HTMLButtonElement | null>(null);

  let byPath = $derived(new Map(library.tracks.map((t) => [t.path, t])));
  let current = $derived(player.track ? byPath.get(player.track) : undefined);
  let fav = $derived(isFavorite(player.track));
  // empty or blank tags count as missing, so no separator stands alone
  let album = $derived(current?.album?.trim() || null);
  let year = $derived(Number(current?.year) > 0 ? current!.year : null);
  // an Apple song's id has no file type to show
  let ext = $derived(
    player.track && !isApple(player.track) ? (/\.([^./\\]+)$/.exec(player.track)?.[1].toUpperCase() ?? null) : null,
  );

  let nextPath = $derived(player.queue[0] ?? player.context[player.at + 1] ?? null);
  let nextTitle = $derived(
    nextPath ? (byPath.get(nextPath)?.title ?? nextPath.split(/[\\/]/).pop() ?? null) : null,
  );
  let upNextCount = $derived(upcoming());

  // Live scrub preview from the top-edge seek rail so elapsed/remaining times track dragging.
  let scrubPos = $state<number | null>(null);
  let shownPos = $derived(scrubPos ?? player.pos);
  let showLeft = $state(localStorage.getItem("timeLeft") === "1");
  function toggleTimeLeft() {
    showLeft = !showLeft;
    localStorage.setItem("timeLeft", showLeft ? "1" : "0");
  }

  let colours = $state(ambientEnabled());
  let vizFailed = $state(false);
  let vizActive = $derived(nowVisualizer.on && !vizFailed);
  let rootEl = $state<HTMLElement | null>(null);
  let panelEl = $state<HTMLElement | null>(null);
  let dimFrom = $state(0.45);
  let full = $state(false);
  // macOS draws its window buttons over the top left corner, except in full screen
  const mac = navigator.userAgent.includes("Mac");
  let winFull = $state(false);
  let idle = $state(false);
  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  function textField(target: EventTarget | null) {
    const el = target as HTMLElement | null;
    if (!el) return false;
    const tag = el.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
  }

  async function setFull(on: boolean) {
    try {
      await getCurrentWindow().setFullscreen(on);
    } catch {
      // harness and missing permission still toggle the page chrome
    }
    full = on;
    if (!on) idle = false;
    bumpIdle();
  }

  function bumpIdle() {
    idle = false;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    if (!full) return;
    idleTimer = setTimeout(() => {
      idle = true;
    }, 3000);
  }

  function onWinKey(e: KeyboardEvent) {
    // an open dialog or lyrics popover owns the keyboard
    if ((e.target as HTMLElement | null)?.closest?.("dialog, [data-lyrics-popover]")) return;
    if (e.key === "Escape" && full) {
      e.preventDefault();
      e.stopImmediatePropagation();
      setFull(false);
      return;
    }
    if ((e.key === "f" || e.key === "F") && !e.metaKey && !e.ctrlKey && !e.altKey && !textField(e.target)) {
      e.preventDefault();
      setFull(!full);
    }
    bumpIdle();
  }

  $effect(() => {
    window.addEventListener("keydown", onWinKey, true);
    window.addEventListener("pointermove", bumpIdle);
    window.addEventListener("pointerdown", bumpIdle);
    const onStore = () => {
      colours = ambientEnabled();
    };
    window.addEventListener("storage", onStore);
    // the system can leave full screen without us (the green button, a gesture)
    const onResize = async () => {
      const on = await getCurrentWindow().isFullscreen().catch(() => null);
      winFull = on ?? false;
      if (on === false && full) {
        full = false;
        idle = false;
      }
    };
    window.addEventListener("resize", onResize);
    onResize();
    return () => {
      window.removeEventListener("keydown", onWinKey, true);
      window.removeEventListener("pointermove", bumpIdle);
      window.removeEventListener("pointerdown", bumpIdle);
      window.removeEventListener("storage", onStore);
      window.removeEventListener("resize", onResize);
      if (idleTimer) clearTimeout(idleTimer);
    };
  });

  onDestroy(() => {
    if (full) getCurrentWindow().setFullscreen(false).catch(() => {});
  });

  let shown = $derived(nowCover());

  // pass the real start of the lyrics/queue column so dimming follows window width and side panels
  $effect(() => {
    const root = rootEl;
    const panel = panelEl;
    if (!root || !panel) {
      dimFrom = 1;
      return;
    }
    const measure = () => {
      const rr = root.getBoundingClientRect();
      const pr = panel.getBoundingClientRect();
      if (!rr.width || !pr.width) {
        dimFrom = 1;
        return;
      }
      const rel = (pr.left - rr.left) / rr.width;
      dimFrom = rel <= 0.12 ? 0 : Math.min(1, rel);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    ro.observe(panel);
    measure();
    return () => ro.disconnect();
  });

  function selectTab(next: Tab, focus = false) {
    tab = next;
    if (focus) {
      (next === "lyrics" ? lyricsTabEl : queueTabEl)?.focus();
    }
  }

  function onTabKeyDown(e: KeyboardEvent) {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      // Keep arrow keys on the tablist from reaching the window seek handler.
      e.stopPropagation();
      selectTab(tab === "lyrics" ? "queue" : "lyrics", true);
    } else if (e.key === "Home") {
      e.preventDefault();
      e.stopPropagation();
      selectTab("lyrics", true);
    } else if (e.key === "End") {
      e.preventDefault();
      e.stopPropagation();
      selectTab("queue", true);
    }
  }
</script>

<!-- focus lands here, so a keyboard user starts on this screen without a ring on the first button -->
<section
  class="now-playing"
  class:full
  class:idle
  class:ambient={!vizActive && colours && !!shown}
  class:visual={vizActive}
  aria-label="Now Playing"
  tabindex="-1"
  bind:this={rootEl}
  {@attach (el: HTMLElement) => el.focus({ preventScroll: true })}
>
  {#if nowVisualizer.on}
    <Visualizer cover={shown} playing={player.state === "playing"} {dimFrom} bind:failed={vizFailed} />
  {/if}
  {#if !vizActive}
    <Ambient src={shown} enabled={colours} />
  {/if}
  <header class="np-top" class:lights={mac && !full && !winFull} data-tauri-drag-region>
    <button
      type="button"
      class="back"
      data-tip="Back to library (Esc)"
      data-tip-below
      onclick={onback}
    >
      <ArrowLeft size={14} aria-hidden="true" />
      <span>Back to library</span>
    </button>

    <div class="tabs" role="tablist" aria-label="Now Playing panel">
      <button
        type="button"
        class="tab"
        class:active={tab === "lyrics"}
        bind:this={lyricsTabEl}
        id="np-tab-lyrics"
        role="tab"
        aria-selected={tab === "lyrics"}
        aria-controls="np-panel-lyrics"
        tabindex={tab === "lyrics" ? 0 : -1}
        onclick={() => selectTab("lyrics")}
        onkeydown={onTabKeyDown}
      >
        Lyrics
      </button>
      <button
        type="button"
        class="tab"
        class:active={tab === "queue"}
        bind:this={queueTabEl}
        id="np-tab-queue"
        role="tab"
        aria-selected={tab === "queue"}
        aria-controls="np-panel-queue"
        tabindex={tab === "queue" ? 0 : -1}
        onclick={() => selectTab("queue")}
        onkeydown={onTabKeyDown}
      >
        <span>Up Next</span>
        {#if upNextCount}
          <span class="tab-count">{upNextCount}</span>
        {/if}
      </button>
    </div>

    <div class="top-actions">
      <button
        type="button"
        class="icon top-icon"
        aria-label={full ? "Leave full screen" : "Full screen"}
        aria-pressed={full}
        data-tip={full ? "Leave full screen (Esc)" : "Full screen (F)"}
        data-tip-below
        data-tip-end
        onclick={() => setFull(!full)}
      >
        {#if full}<Minimize2 size={16} />{:else}<Maximize2 size={16} />{/if}
      </button>
      <button
        type="button"
        class="icon top-icon"
        aria-label="Open mini player"
        data-tip="Mini player"
        data-tip-below
        data-tip-end
        onclick={() => invoke("open_popout")}
      >
        <PictureInPicture2 size={16} />
      </button>
    </div>
  </header>

  <div class="np-body">
    <div class="np-sleeve-col" data-morph="now">
      <div class="np-sleeve">
        {#each shown ? [shown] : [] as src (src)}
          <img {src} alt="" in:arrive out:linger />
        {:else}
          <ImageIcon size={56} strokeWidth={1.1} />
        {/each}
      </div>

      <div class="np-caption">
        <div class="np-meta">
          <h1 class:idle={!player.track} title={current?.title}>
            {current?.title ?? (player.track ? "—" : "Not playing")}
          </h1>
          <div class="np-links">
            <button
              type="button"
              class="link artist"
              disabled={!current}
              onclick={() => current && onopen(current, "artists")}
            >
              {current?.artist?.trim() || (player.track ? "Unknown Artist" : "\u00a0")}
            </button>
            {#if album}
              <span class="sep" aria-hidden="true">·</span>
              <button
                type="button"
                class="link album"
                onclick={() => current && onopen(current, "albums")}
              >
                {album}{#if year}&nbsp;<span class="year">({year})</span>{/if}
              </button>
            {:else if year}
              <span class="sep" aria-hidden="true">·</span>
              <span class="year">{year}</span>
            {/if}
          </div>
        </div>
        {#if ext}
          <span class="fmt-tag">{ext}</span>
        {/if}
      </div>
    </div>

    <div
      class="np-panel-col"
      bind:this={panelEl}
      role="tabpanel"
      id={tab === "lyrics" ? "np-panel-lyrics" : "np-panel-queue"}
      aria-labelledby={tab === "lyrics" ? "np-tab-lyrics" : "np-tab-queue"}
    >
      {#if tab === "lyrics"}
        <Lyrics track={player.track} variant="stage" />
      {:else}
        <QueueList mode="panel" />
      {/if}
    </div>
  </div>

  <footer class="np-bar">
    <SeekBar variant="rail" onscrub={(p) => (scrubPos = p)} />

    <div class="np-bar-left">
      {#if playbackError.message}
        <div class="error-row" role="alert">
          <AlertCircle size={13} aria-hidden="true" />
          <span class="error-text" title={playbackError.message}>{playbackError.message}</span>
          <button
            type="button"
            class="error-dismiss"
            aria-label="Dismiss error"
            onclick={dismissPlaybackError}
          >
            <X size={12} />
          </button>
        </div>
      {:else if nextTitle}
        <button
          type="button"
          class="up-next-peek"
          onclick={() => selectTab("queue", true)}
          title="Up next: {nextTitle}"
        >
          <span class="peek-label">UP NEXT</span>
          <span class="sep" aria-hidden="true">·</span>
          <span class="peek-title">{nextTitle}</span>
        </button>
      {/if}
    </div>

    <div class="np-bar-center">
      <span class="time start">{player.track ? fmt(shownPos) : "—:—"}</span>
      <button
        type="button"
        class="icon bar-fav"
        class:on={fav}
        aria-pressed={fav}
        aria-label={fav ? "Remove from favorites" : "Add to favorites"}
        data-tip={fav ? "Remove from favorites" : "Add to favorites"}
        disabled={!player.track}
        onclick={(e) => {
            if (!fav) pop(e.currentTarget.querySelector("svg"));
            if (player.track) toggleFavorite(player.track);
          }}
      >
        <Heart size={17} fill={fav ? "currentColor" : "none"} />
      </button>
      <Transport compact />
      <button
        type="button"
        class="time total"
        aria-label={showLeft ? "Show total time" : "Show time left"}
        data-tip={showLeft ? "Show total time" : "Show time left"}
        disabled={!player.track}
        onclick={toggleTimeLeft}
      >
        {#if !player.track}—:—{:else if showLeft}-{fmt(Math.max(0, player.duration - shownPos))}{:else}{fmt(player.duration)}{/if}
      </button>
    </div>

    <div class="np-bar-right">
      <VolumeControl />
    </div>
  </footer>
</section>

<style>
  .now-playing {
    container-type: size;
    position: relative;
    display: grid;
    grid-template-rows: 52px minmax(0, 1fr) 72px;
    box-sizing: border-box;
    height: 100%;
    background: var(--ground);
    color: var(--text);
    outline: none;
    overflow: hidden;
  }
  /* over colour the quiet greys move closer to the text, which leaves room for a brighter field */
  .now-playing.ambient {
    --muted: color-mix(in srgb, var(--text) 76%, var(--ground));
    --faint: var(--muted);
    --rule: color-mix(in srgb, var(--text) 16%, transparent);
  }
  .now-playing.ambient .np-bar {
    background: transparent;
  }
  .now-playing.ambient .fmt-tag {
    color: var(--muted);
  }
  .now-playing.visual {
    color-scheme: dark;
    color: var(--text);
    --muted: color-mix(in srgb, var(--text) 86%, var(--ground));
    --faint: color-mix(in srgb, var(--text) 76%, var(--ground));
    --rule: color-mix(in srgb, var(--text) 16%, transparent);
    --viz-note-top: 64px;
  }
  .now-playing.visual .np-top {
    background: linear-gradient(to bottom, rgb(6 6 10 / 0.78), rgb(6 6 10 / 0.54));
  }
  .now-playing.visual .np-bar {
    background: rgb(6 6 10 / 0.78);
  }
  .now-playing.visual .np-sleeve {
    box-shadow: 0 14px 40px #000a;
    border-color: rgb(255 255 255 / 0.14);
  }
  .now-playing.visual .np-caption {
    position: relative;
    z-index: 0;
  }
  /* soft dark veil behind title/artist so bright white-cover dots keep >= 4.5:1 contrast */
  .now-playing.visual .np-caption::before {
    content: "";
    position: absolute;
    inset: -18px -22px -22px -22px;
    z-index: -1;
    border-radius: 16px;
    background: rgb(6 6 10 / 0.84);
    filter: blur(12px);
    pointer-events: none;
  }
  .now-playing.visual .fmt-tag {
    color: var(--muted);
  }
  /* the queue has small text over its full width, so it needs a darker ground than the lyrics */
  .now-playing.visual #np-panel-queue {
    position: relative;
    z-index: 0;
  }
  .now-playing.visual #np-panel-queue::before {
    content: "";
    position: absolute;
    inset: 0 -20px;
    z-index: -1;
    background: rgb(6 6 10 / 0.72);
    filter: blur(20px);
    pointer-events: none;
  }
  /* full screen covers the sidebar too: only the cover, the words and the colours */
  .now-playing.full {
    position: fixed;
    inset: 0;
    z-index: 50;
    --sleeve: min(40cqw, 58cqh);
  }
  .np-top,
  .np-body,
  .np-bar {
    position: relative;
    z-index: 1;
  }
  .now-playing.idle {
    cursor: none;
  }
  .now-playing.idle .np-top,
  .now-playing.idle .np-bar {
    opacity: 0;
    pointer-events: none;
  }
  .top-actions {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .np-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 0 28px;
    border-bottom: 1px solid var(--rule);
    transition: opacity 180ms ease;
  }
  .np-top.lights {
    padding-left: 84px;
  }
  .back {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-small);
    color: var(--muted);
    cursor: pointer;
    border-radius: var(--radius-small);
    white-space: nowrap;
  }
  .back:hover {
    color: var(--text);
  }
  .back:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .tabs {
    display: flex;
    align-items: center;
    gap: 20px;
    height: 100%;
  }
  .tab {
    all: unset;
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    box-sizing: border-box;
    padding: 0 6px;
    color: var(--muted);
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    border-radius: var(--radius-small);
  }
  .tab:hover {
    color: var(--text);
  }
  .tab.active {
    color: var(--text);
    font-weight: 600;
  }
  .tab.active::after {
    content: "";
    position: absolute;
    left: 2px;
    right: 2px;
    bottom: -10px;
    height: 2px;
    background: var(--accent);
  }
  .tab:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .tab-count {
    font-family: var(--font-num);
    font-size: 11px;
    color: var(--faint);
  }
  .tab.active .tab-count {
    color: var(--muted);
  }
  .top-icon {
    width: 32px;
    height: 32px;
  }

  .np-body {
    display: grid;
    grid-template-columns: minmax(220px, var(--sleeve, min(38cqw, 400px))) minmax(0, 1fr);
    gap: 44px;
    align-items: stretch;
    padding: 28px 36px;
    min-height: 0;
    overflow: hidden;
  }
  .np-sleeve-col {
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-width: 0;
    min-height: 0;
  }
  .np-sleeve {
    position: relative;
    display: grid;
    place-items: center;
    width: 100%;
    max-width: min(100%, calc(100cqh - 230px));
    aspect-ratio: 1;
    overflow: hidden;
    border: 1px solid var(--rule);
    border-radius: var(--radius-row);
    background: var(--surface);
    color: var(--faint);
  }
  .np-sleeve img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .np-caption {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    margin-top: 16px;
    padding-top: 12px;
    border-top: 2px solid var(--rule);
    width: 100%;
    max-width: min(100%, calc(100cqh - 230px));
    min-width: 0;
  }
  .np-meta {
    min-width: 0;
    flex: 1;
  }
  h1 {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    font-size: 22px;
    font-weight: 600;
    line-height: 1.25;
    letter-spacing: -0.01em;
    overflow-wrap: anywhere;
  }
  h1.idle {
    color: var(--muted);
    font-weight: 500;
  }
  .np-links {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 6px;
    margin-top: 6px;
    font-size: 13px;
    color: var(--muted);
  }
  .link {
    all: unset;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    cursor: pointer;
    border-radius: var(--radius-small);
  }
  .link:disabled {
    cursor: default;
  }
  .link:hover:not(:disabled) {
    color: var(--text);
    text-decoration: underline;
  }
  .link:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .artist {
    color: var(--text);
    font-weight: 500;
  }
  .sep {
    color: var(--faint);
    flex: none;
  }
  .year {
    font-family: var(--font-num);
    font-size: 11.5px;
    color: var(--faint);
  }
  .fmt-tag {
    flex: none;
    margin-top: 4px;
    font-family: var(--font-num);
    font-size: 11px;
    font-weight: 500;
    color: var(--accent);
  }

  .np-panel-col {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    max-width: 680px;
  }

  .np-bar {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
    align-items: center;
    gap: 16px;
    padding: 0 24px;
    background: var(--surface);
    border-top: 1px solid var(--rule);
    transition: opacity 180ms ease;
  }
  .np-bar-left {
    min-width: 0;
    display: flex;
    align-items: center;
  }
  .up-next-peek {
    all: unset;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    min-width: 0;
    font-size: var(--fs-small);
    color: var(--muted);
    cursor: pointer;
    border-radius: var(--radius-small);
  }
  .up-next-peek:hover {
    color: var(--text);
  }
  .up-next-peek:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .peek-label {
    flex: none;
    font-family: var(--font-num);
    font-size: 10.5px;
    letter-spacing: 0.05em;
    color: var(--faint);
  }
  .peek-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .error-row {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    font-size: var(--fs-small);
    color: var(--negative);
  }
  .error-row :global(svg) {
    flex: none;
  }
  .error-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .error-dismiss {
    all: unset;
    display: grid;
    place-items: center;
    flex: none;
    width: 18px;
    height: 18px;
    border-radius: var(--radius-small);
    color: var(--negative);
    cursor: pointer;
  }
  .error-dismiss:hover {
    background: var(--raised);
  }
  .error-dismiss:focus-visible {
    outline: 2px solid var(--accent);
  }

  .np-bar-center {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .bar-fav {
    width: 32px;
    height: 32px;
  }
  .time {
    flex: none;
    min-width: 2.75rem;
    font-family: var(--font-num);
    font-size: 11.5px;
    color: var(--muted);
  }
  .time.start {
    text-align: right;
  }
  .total {
    all: unset;
    flex: none;
    min-width: 2.75rem;
    font-family: var(--font-num);
    font-size: 11.5px;
    color: var(--muted);
    cursor: pointer;
    text-align: left;
  }
  .total:disabled {
    cursor: default;
  }
  .total:hover:not(:disabled) {
    color: var(--text);
  }
  .total:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: var(--radius-small);
  }
  .np-bar-right {
    display: flex;
    align-items: center;
    justify-content: flex-end;
  }

  /* Medium container widths (e.g. 1000x680 with sidebar -> 780px container) */
  @container (max-width: 840px) {
    .np-top {
      padding: 0 20px;
    }
    .np-body {
      grid-template-columns: minmax(190px, 240px) minmax(0, 1fr);
      gap: 28px;
      padding: 20px 24px;
    }
    .np-bar {
      padding: 0 16px;
      gap: 10px;
    }
    .np-bar-left {
      display: none;
    }
    .np-bar {
      grid-template-columns: 1fr auto;
    }
    .np-bar-center {
      justify-self: start;
    }
  }

  /* Narrow or low windows (720x480 -> 500x480 container): small cover in a header row, tabs take the rest */
  @container (max-width: 680px) or (max-height: 520px) {
    .now-playing {
      grid-template-rows: 44px minmax(0, 1fr) 64px;
    }
    .now-playing.visual {
      --viz-note-top: 52px;
    }
    .now-playing.visual .np-sleeve-col {
      background: rgb(6 6 10 / 0.74);
    }
    .now-playing.visual .np-caption::before {
      display: none;
    }
    .np-top {
      padding: 0 14px;
    }
    .tab.active::after {
      bottom: -6px;
    }
    .np-body {
      display: flex;
      flex-direction: column;
      gap: 0;
      padding: 0;
    }
    .np-sleeve-col {
      flex-direction: row;
      align-items: center;
      gap: 12px;
      flex: none;
      padding: 10px 16px;
      border-bottom: 1px solid var(--rule);
    }
    .np-sleeve {
      width: 52px;
      height: 52px;
      max-width: none;
      flex: none;
    }
    .np-sleeve :global(svg) {
      width: 22px;
      height: 22px;
    }
    .np-caption {
      margin-top: 0;
      padding-top: 0;
      border-top: none;
      max-width: none;
      flex: 1;
      align-items: center;
    }
    h1 {
      font-size: 16px;
      -webkit-line-clamp: 1;
      line-clamp: 1;
    }
    .np-links {
      margin-top: 2px;
      font-size: var(--fs-small);
      flex-wrap: nowrap;
      overflow: hidden;
    }
    .np-panel-col {
      flex: 1;
      min-height: 0;
      max-width: none;
      padding: 10px 16px 0;
    }
    .np-bar {
      grid-template-columns: 1fr auto;
      padding: 0 12px;
      gap: 8px;
    }
    .np-bar-left {
      display: none;
    }
    .np-bar-center {
      gap: 6px;
      justify-self: start;
    }
    .time,
    .total {
      min-width: 2.3rem;
      font-size: 11px;
    }
    .np-bar-right :global(.slider) {
      display: none;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .np-top,
    .np-bar {
      transition: none;
    }
  }
</style>
