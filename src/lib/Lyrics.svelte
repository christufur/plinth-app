<script lang="ts">
  import { untrack } from "svelte";
  import ArrowDown from "@lucide/svelte/icons/arrow-down";
  import { player, seek } from "$lib/player.svelte";
  import { lyricsOf, online, type FetchedLyrics } from "$lib/online.svelte";
  import { lineAt, parseSynced, type Line } from "$lib/lrc";
  import {
    SCROLL_KEYS,
    centeredScrollTop,
    gapWindow,
    hasWordTimes,
    interpPos,
    isManualScroll,
    lineOpacity,
    wordFill,
  } from "$lib/lyricsFollow";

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

  let lines = $derived(lyrics?.synced ? parseSynced(lyrics.synced) : []);
  // lines that did not parse still read better than nothing, but raw XML does not
  let plain = $derived(lyrics?.plain ?? (lyrics?.synced?.startsWith("<") ? null : lyrics?.synced));
  // Memoized by value in Svelte 5: position ticks inside the same line produce no downstream updates.
  let active = $derived(lines.length ? lineAt(lines, player.pos) : -1);
  let worded = $derived(hasWordTimes(lines));

  function lineEls(box: HTMLElement): HTMLElement[] {
    return [...box.querySelectorAll<HTMLElement>(":scope > .line")];
  }

  function scrollToIndex(box: HTMLElement, idx: number, smooth: boolean) {
    const el = lineEls(box)[idx];
    if (!el) return;
    const allowSmooth = smooth && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    programmaticUntil = performance.now() + (allowSmooth ? 700 : 100);
    box.scrollTo({
      top: centeredScrollTop(el.offsetTop, el.clientHeight, box.clientHeight),
      behavior: allowSmooth ? "smooth" : "auto",
    });
  }

  function paintLines(box: HTMLElement, idx: number) {
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const els = lineEls(box);
    const pos = player.pos;
    for (let i = 0; i < els.length; i++) {
      const el = els[i];
      const line = lines[i];
      const d = idx < 0 ? i + 1 : i - idx;
      const bgOn = !!line?.background && pos >= line.time && pos < (line.end ?? line.time + 4);
      el.style.opacity = String(bgOn || line?.background ? Math.max(0.78, lineOpacity(d)) : lineOpacity(d));
      el.classList.toggle("active", i === idx || bgOn);
      el.classList.toggle("far", Math.abs(d) >= 4 && !reduce && i !== idx && !bgOn);
      if (i === idx) el.setAttribute("aria-current", "true");
      else el.removeAttribute("aria-current");
      const fill = i === idx || bgOn ? null : i < idx ? 1 : 0;
      if (fill != null) {
        for (const w of el.querySelectorAll<HTMLElement>(".word")) w.style.setProperty("--fill", String(fill));
      }
    }
  }

  function paintWords(box: HTMLElement, idx: number, pos: number) {
    const els = lineEls(box);
    const paint = (el: HTMLElement | undefined) => {
      if (!el) return;
      for (const w of el.querySelectorAll<HTMLElement>(".word")) {
        w.style.setProperty("--fill", String(wordFill(pos, Number(w.dataset.t), Number(w.dataset.e))));
      }
    };
    paint(els[idx]);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.background && pos >= line.time && pos < (line.end ?? line.time + 4)) paint(els[i]);
    }
  }

  function paintGap(box: HTMLElement, pos: number) {
    for (const gap of box.querySelectorAll<HTMLElement>(":scope > .gap")) {
      const start = Number(gap.dataset.start);
      const end = Number(gap.dataset.end);
      const on = pos >= start && pos < end;
      gap.hidden = !on;
      if (!on) continue;
      const p = wordFill(pos, start, end);
      const dots = gap.querySelectorAll<HTMLElement>(".dot");
      dots.forEach((dot, i) => {
        const a = i / dots.length;
        const b = (i + 1) / dots.length;
        dot.style.setProperty("--fill", String(p <= a ? 0 : p >= b ? 1 : (p - a) / (b - a)));
      });
    }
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

    paintLines(box, idx);
    paintGap(box, untrack(() => player.pos));

    if (idx >= 0 && following && idx !== prevActive) {
      scrollToIndex(box, idx, prevActive >= 0);
    }

    prevActive = idx;
  });

  // One rAF clock between 250 ms position events, only while words can fill.
  $effect(() => {
    const box = listEl;
    const currentLines = lines;
    const playing = player.state === "playing";
    const pos = player.pos;
    if (!box || !worded || !currentLines.length) return;

    let eventPos = pos;
    let eventAt = performance.now();
    let raf = 0;
    let stopped = false;

    const tick = (now: number) => {
      if (stopped) return;
      if (document.visibilityState !== "visible" || player.state !== "playing") return;
      const t = interpPos(eventPos, eventAt, now, true);
      const idx = lineAt(currentLines, t);
      paintWords(box, idx, t);
      paintGap(box, t);
      raf = requestAnimationFrame(tick);
    };

    const onVis = () => {
      if (document.visibilityState === "visible" && player.state === "playing" && !raf) {
        eventAt = performance.now();
        eventPos = player.pos;
        raf = requestAnimationFrame(tick);
      }
    };
    document.addEventListener("visibilitychange", onVis);

    paintWords(box, lineAt(currentLines, pos), pos);
    paintGap(box, pos);
    if (playing && document.visibilityState === "visible") raf = requestAnimationFrame(tick);

    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVis);
    };
  });

  $effect(() => {
    const pos = player.pos;
    const box = listEl;
    if (!box || worded) return;
    paintGap(box, pos);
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

  function gapAfter(i: number, sheet: Line[]) {
    return gapWindow(sheet, i);
  }
</script>

<div class="lyrics-wrap">
  <div class="kicker">
    <span>
      {#if lines.length}
        Synced lyrics
      {:else if plain}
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
      {@const intro = gapAfter(-1, lines)}
      {#if intro}
        <div class="gap" data-start={intro.start} data-end={intro.end} hidden>
          <span class="dot"></span><span class="dot"></span><span class="dot"></span>
        </div>
      {/if}
      {#each lines as line, i (i)}
        <button
          type="button"
          class="line"
          class:second={line.agent === "second"}
          class:bg={line.background}
          tabindex="-1"
          onclick={() => seekToLine(line.time)}
        >
          {#if line.words?.length}
            {#each line.words as word, wi (wi)}
              <span class="word" data-t={word.time} data-e={word.end}
                ><span class="w-base">{word.text}</span><span class="w-fill" aria-hidden="true">{word.text}</span></span
              >{wi < line.words.length - 1 ? " " : ""}
            {/each}
          {:else}
            {line.text}
          {/if}
        </button>
        {@const gap = gapAfter(i, lines)}
        {#if gap}
          <div class="gap" data-start={gap.start} data-end={gap.end} hidden>
            <span class="dot"></span><span class="dot"></span><span class="dot"></span>
          </div>
        {/if}
      {/each}
    {:else if plain}
      <div class="plain">{plain}</div>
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
    font-size: var(--lyric-size, 22px);
    line-height: 1.45;
    color: var(--text);
    cursor: pointer;
    overflow-wrap: anywhere;
  }
  .line:hover {
    opacity: 1;
  }
  .line:global(.active) {
    border-left-color: var(--accent);
    color: var(--text);
    font-weight: 600;
  }
  .line:global(.far) {
    filter: blur(1.2px);
  }
  .line.second {
    text-align: right;
    padding: 4px 18px 4px 8px;
    border-left: none;
    border-right: 2px solid transparent;
    border-radius: var(--radius-small) 0 0 var(--radius-small);
  }
  .line.second:global(.active) {
    border-right-color: var(--accent);
  }
  .line.bg {
    font-size: 0.75em;
    font-weight: 500;
  }
  .word {
    position: relative;
    display: inline-block;
  }
  .line:global(.active) .w-base {
    color: var(--muted);
  }
  .line:global(.active) .w-fill {
    color: var(--text);
  }
  .w-fill {
    position: absolute;
    left: 0;
    top: 0;
    width: calc(var(--fill, 0) * 100%);
    overflow: hidden;
    white-space: nowrap;
    color: var(--text);
    pointer-events: none;
  }
  .line:not(:global(.active)) .w-fill {
    width: 0;
  }
  .gap {
    display: flex;
    gap: 8px;
    padding: 8px 18px;
  }
  .gap[hidden] {
    display: none;
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--faint);
    opacity: calc(0.25 + 0.55 * var(--fill, 0));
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
    .line.bg {
      font-size: 14px;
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
    .line:global(.far) {
      filter: none;
    }
  }
</style>
