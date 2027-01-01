<script lang="ts">
  import ArrowDown from "@lucide/svelte/icons/arrow-down";
  import { player, seek } from "$lib/player.svelte";
  import { lyricsOf, online, type FetchedLyrics } from "$lib/online.svelte";
  import { lineAt, parseLrc } from "$lib/lrc";
  import { SCROLL_KEYS, centeredScrollTop, isManualScroll } from "$lib/lyricsFollow";

  let { track }: { track: string | null } = $props();

  let lyrics = $state<FetchedLyrics | null>(null);
  let loading = $state(false);
  let following = $state(true);
  let listEl = $state<HTMLElement | null>(null);

  // Timestamp until which scroll events are caused by our own smooth scrollTo.
  let programmaticUntil = 0;

  $effect(() => {
    const path = track;
    // Read here so toggling the online switch re-runs the lookup immediately.
    const on = online.enabled;
    lyrics = null;
    loading = false;
    following = true;
    if (!path) return;

    // Offline reads the local cache immediately; delay the loading indicator so cache hits don't flicker.
    const wait = setTimeout(() => {
      loading = on;
    }, 100);

    lyricsOf(path).then((l) => {
      clearTimeout(wait);
      if (track !== path) return;
      lyrics = l;
      loading = false;
    });

    return () => clearTimeout(wait);
  });

  let lines = $derived(lyrics?.synced ? parseLrc(lyrics.synced) : []);
  // Memoized by value in Svelte 5: position ticks inside the same line produce no downstream updates.
  let active = $derived(lines.length ? lineAt(lines, player.pos) : -1);

  function scrollToIndex(box: HTMLElement, idx: number, smooth: boolean) {
    const el = box.children[idx] as HTMLElement | undefined;
    if (!el) return;
    const allowSmooth = smooth && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    programmaticUntil = performance.now() + (allowSmooth ? 700 : 100);
    box.scrollTo({
      top: centeredScrollTop(el.offsetTop, el.clientHeight, box.clientHeight),
      behavior: allowSmooth ? "smooth" : "auto",
    });
  }

  // Track previous active index in plain JS so line transitions mutate only O(1) DOM nodes
  // instead of re-evaluating bindings across hundreds of lines on every tick.
  let prevActive = -1;
  let prevLinesRef: typeof lines | null = null;

  $effect(() => {
    const currentLines = lines;
    const idx = active;
    const box = listEl;
    if (!box) return;

    if (prevLinesRef !== currentLines) {
      prevLinesRef = currentLines;
      prevActive = -1;
      programmaticUntil = performance.now() + 100;
      box.scrollTop = 0;
    }

    if (prevActive >= 0 && prevActive !== idx) {
      const old = box.children[prevActive] as HTMLElement | undefined;
      old?.classList.remove("active");
      old?.removeAttribute("aria-current");
      for (let d = 1; d <= 2; d++) {
        (box.children[prevActive + d] as HTMLElement | undefined)?.classList.remove("upcoming");
      }
    }

    if (idx >= 0) {
      const cur = box.children[idx] as HTMLElement | undefined;
      if (cur) {
        cur.classList.add("active");
        cur.setAttribute("aria-current", "true");
        for (let d = 1; d <= 2; d++) {
          (box.children[idx + d] as HTMLElement | undefined)?.classList.add("upcoming");
        }
        if (following) {
          scrollToIndex(box, idx, prevActive >= 0);
        }
      }
    }

    prevActive = idx;
  });

  function pauseFollow() {
    if (lines.length && following) {
      following = false;
    }
  }

  function onScroll() {
    if (!lines.length || !following) return;
    if (isManualScroll(performance.now(), programmaticUntil)) {
      following = false;
    }
  }

  function onKeyDown(e: KeyboardEvent) {
    if (SCROLL_KEYS.has(e.key)) {
      pauseFollow();
    }
  }

  function resumeFollow() {
    following = true;
    if (listEl && active >= 0) {
      scrollToIndex(listEl, active, true);
    }
  }

  function seekToLine(time: number) {
    following = true;
    seek(time);
  }
</script>

<div class="lyrics-wrap">
  <div class="kicker">
    <span>
      {#if lines.length}
        Synced lyrics
      {:else if lyrics?.plain ?? lyrics?.synced}
        Plain lyrics
      {:else}
        Lyrics
      {/if}
    </span>
    {#if lines.length}
      <span class="hint">Click any line to seek</span>
    {/if}
  </div>

  <!-- One Tab stop for the whole sheet (arrow keys scroll it); synced lines still seek on click. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div
    class="sheet"
    bind:this={listEl}
    role="region"
    aria-label="Lyrics"
    tabindex="0"
    onwheel={pauseFollow}
    ontouchmove={pauseFollow}
    onscroll={onScroll}
    onkeydown={onKeyDown}
  >
    {#if !track}
      <p class="status">No track playing.</p>
    {:else if loading}
      <p class="status">Looking up lyrics…</p>
    {:else if lines.length}
      {#each lines as line, i (i)}
        <button type="button" class="line" tabindex="-1" onclick={() => seekToLine(line.time)}>
          {line.text}
        </button>
      {/each}
    {:else if lyrics?.plain ?? lyrics?.synced}
      <!-- synced lines that didn't parse still read better than nothing -->
      <div class="plain">{lyrics.plain ?? lyrics.synced}</div>
    {:else}
      <p class="status">{online.enabled ? "No lyrics found." : "Online lookups are off."}</p>
    {/if}
  </div>

  {#if lines.length && !following}
    <button type="button" class="follow-btn" onclick={resumeFollow}>
      <ArrowDown size={14} aria-hidden="true" />
      <span>Follow lyrics</span>
    </button>
  {/if}
</div>

<style>
  .lyrics-wrap {
    position: relative;
    display: flex;
    flex-direction: column;
    min-height: 0;
    height: 100%;
  }
  .kicker {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding-bottom: 12px;
    margin-bottom: 8px;
    border-bottom: 1px solid var(--rule);
    font-family: var(--font-num);
    font-size: 11px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--faint);
    flex: none;
  }
  .sheet {
    /* offsetTop of each line resolves against this scrolling container */
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: auto;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 8px 4px 56px 0;
    outline: none;
  }
  .sheet:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: var(--radius-small);
  }
  .line {
    all: unset;
    display: block;
    box-sizing: border-box;
    width: 100%;
    padding: 4px 8px 4px 18px;
    border-left: 2px solid transparent;
    border-radius: 0 var(--radius-small) var(--radius-small) 0;
    font-family: ui-serif, "Iowan Old Style", "Palatino Linotype", Georgia, serif;
    font-size: 22px;
    line-height: 1.45;
    color: var(--faint);
    cursor: pointer;
    overflow-wrap: anywhere;
  }
  .line:hover {
    color: var(--muted);
  }
  .line:global(.upcoming) {
    color: var(--muted);
  }
  .line:global(.active) {
    border-left-color: var(--accent);
    color: var(--text);
    font-weight: 600;
  }
  .plain {
    white-space: pre-wrap;
    padding: 4px 4px 24px 0;
    font-family: ui-serif, "Iowan Old Style", "Palatino Linotype", Georgia, serif;
    font-size: 19px;
    line-height: 1.65;
    color: var(--text);
    overflow-wrap: anywhere;
  }
  .status {
    margin: 12px 0;
    font-size: 14px;
    color: var(--muted);
  }
  .follow-btn {
    position: absolute;
    right: 12px;
    bottom: 12px;
    z-index: 3;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 14px;
    border: 1px solid var(--primary);
    border-radius: var(--radius-pill);
    background: var(--primary);
    color: var(--on-primary);
    font-size: var(--fs-small);
    font-weight: 600;
    cursor: pointer;
    transition: opacity 140ms ease, transform 140ms ease;
  }
  .follow-btn:hover {
    opacity: 0.9;
  }
  .follow-btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  @container (max-width: 680px) or (max-height: 520px) {
    .kicker {
      padding-bottom: 8px;
      margin-bottom: 4px;
    }
    .hint {
      display: none;
    }
    .line {
      font-size: 18px;
      line-height: 1.4;
      padding: 3px 6px 3px 14px;
    }
    .plain {
      font-size: 16px;
      line-height: 1.55;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .follow-btn {
      transition: none;
    }
  }
</style>
