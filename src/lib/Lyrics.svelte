<script lang="ts">
  import { tick, untrack } from "svelte";
  import ArrowDown from "@lucide/svelte/icons/arrow-down";
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import Check from "@lucide/svelte/icons/check";
  import Copy from "@lucide/svelte/icons/copy";
  import Minus from "@lucide/svelte/icons/minus";
  import Plus from "@lucide/svelte/icons/plus";
  import RotateCcw from "@lucide/svelte/icons/rotate-ccw";
  import Search from "@lucide/svelte/icons/search";
  import X from "@lucide/svelte/icons/x";
  import { fmt, player, seek } from "$lib/player.svelte";
  import {
    lyricsOf,
    lyricsSearchQuery,
    online,
    saveLyricsChoice,
    searchLyrics,
    type FetchedLyrics,
    type LyricsCandidate,
  } from "$lib/online.svelte";
  import { lineAt, parseSynced, type Line, type Syllable } from "$lib/lrc";
  import {
    AUTO_RESUME_MS,
    SCROLL_KEYS,
    TEXT_SIZE_SCALE,
    TIMING_STEP,
    anchorScrollTop,
    applyTimingShift,
    createSmoother,
    flipDelay,
    formatTimingShift,
    gapState,
    gapWindow,
    isHeldWord,
    isLive,
    overlapLines,
    isRtlLine,
    lineBlur,
    lineOpacity,
    loadTextSize,
    loadTimingShift,
    pushEnginePos,
    saveTextSize,
    saveTimingShift,
    seekTimeForLine,
    stepSmoother,
    stepTimingShift,
    wordFill,
    wordGlow,
    wordLift,
    type TextSize,
  } from "$lib/lyricsFollow";

  let { track, variant = "stage" }: { track: string | null; variant?: "stage" | "panel" } = $props();

  // Gentle damped spring curve (~600 ms); falls back to cubic-bezier on Safari 17.0/17.1 where linear() is absent.
  const SPRING_LINEAR =
    "linear(0, 0.008, 0.032, 0.072, 0.125, 0.189, 0.261, 0.338, 0.417, 0.496, 0.573, 0.646, 0.713, 0.774, 0.828, 0.875, 0.914, 0.946, 0.971, 0.99, 1.004, 1.013, 1.018, 1.02, 1.019, 1.016, 1.012, 1.008, 1.004, 1.001, 1)";
  const SPRING_BEZIER = "cubic-bezier(0.22, 1.04, 0.36, 1)";
  const FLIP_EASING =
    typeof CSS !== "undefined" && CSS.supports?.("animation-timing-function", "linear(0, 1)")
      ? SPRING_LINEAR
      : SPRING_BEZIER;

  type WordEntry = {
    el: HTMLElement;
    time: number;
    end: number;
    held: boolean;
    parts?: Syllable[];
    fill: number;
    lift: number;
    glow: number;
  };
  type GapEntry = {
    rowEl: HTMLElement;
    gapEl: HTMLElement;
    dots: HTMLElement[];
    start: number;
    end: number;
    orderIdx: number;
  };

  let lyrics = $state<FetchedLyrics | null>(null);
  let pending = $state(false);
  let slow = $state(false);
  let failed = $state(false);
  let attempt = $state(0);
  let following = $state(true);
  let hovering = $state(false);
  let focused = $state(false);
  let textSize = $state<TextSize>(loadTextSize());
  let timingShift = $state(0);

  let popoverOpen = $state(false);
  let popoverView = $state<"menu" | "find">("menu");
  let copied = $state(false);
  let copyTimer: ReturnType<typeof setTimeout> | null = null;

  let searchQuery = $state("");
  let searching = $state(false);
  let searchError = $state<string | null>(null);
  let candidates = $state<LyricsCandidate[]>([]);
  let savingChoice = $state(false);

  let wrapEl = $state<HTMLElement | null>(null);
  let scrolledAt = $state(0);
  let listEl = $state<HTMLElement | null>(null);
  let aaBtnEl = $state<HTMLButtonElement | null>(null);
  let searchInputEl = $state<HTMLInputElement | null>(null);

  const stage = $derived(variant === "stage");
  const reading = $derived(hovering || focused || !following || popoverOpen);
  const scaleVal = $derived(TEXT_SIZE_SCALE[textSize]);

  let lines = $derived(lyrics?.synced ? parseSynced(lyrics.synced) : []);
  // lines that did not parse still read better than nothing, but raw XML does not
  let plain = $derived(lyrics?.plain ?? (lyrics?.synced?.startsWith("<") ? null : (lyrics?.synced ?? null)));
  let hasAnyLyrics = $derived(lines.length > 0 || !!plain);
  let showCredit = $derived(hasAnyLyrics && lyrics?.source !== "own");
  let hasDuet = $derived(lines.some((l) => l.agent === "second"));
  let rtlFlags = $derived(lines.map((l) => isRtlLine(l.text)));
  let introGap = $derived(gapWindow(lines, -1));
  let lineGaps = $derived(lines.map((_, i) => gapWindow(lines, i)));

  // Non-reactive DOM caches & motion state so the rAF loop does zero queries or layout reads.
  let rowEls: HTMLElement[] = [];
  let btnEls: HTMLElement[] = [];
  let rowOrderByLine: number[] = [];
  let allRows: HTMLElement[] = [];
  let wordEntries: WordEntry[][] = [];
  let extraIndices = new Set<number>();
  let gapEntries: GapEntry[] = [];
  const activeAnims = new Map<HTMLElement, Animation>();

  const smoother = createSmoother();
  let curActive = -1;
  let curGap = -1;
  let pendingSeek = true;
  // a click on a line asks the next jump to glide like normal playback
  let glide = false;
  let searchSeq = 0;

  const motion = typeof matchMedia !== "undefined" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  const prefersReducedMotion = () => !!motion?.matches;

  function cancelFlip() {
    for (const anim of activeAnims.values()) anim.cancel();
    activeAnims.clear();
  }

  // Load lyrics & per-song timing offset when the song or online switch changes.
  $effect(() => {
    const path = track;
    // Read here so toggling the online switch re-runs the lookup immediately.
    void online.enabled;
    void attempt;
    lyrics = null;
    pending = !!path;
    slow = false;
    failed = false;
    following = true;
    popoverOpen = false;
    popoverView = "menu";
    searchSeq++;
    searching = false;
    searchQuery = "";
    candidates = [];
    searchError = null;
    scrolledAt = 0;
    timingShift = path ? loadTimingShift(path) : 0;
    if (!path) return;

    // delay the loading text so cache hits don't flicker
    const wait = setTimeout(() => (slow = true), 100);
    let stale = false;
    // untracked: a library rescan must not reload the sheet
    untrack(() => lyricsOf(path))
      .then(
        (l) => {
          if (stale) return;
          clearTimeout(wait);
          // in one step: the sheet must be in the DOM when the row cache is built
          lyrics = l;
          pending = false;
        },
        () => {
          if (stale) return;
          clearTimeout(wait);
          failed = true;
          pending = false;
        },
      );

    return () => {
      stale = true;
      clearTimeout(wait);
    };
  });

  // Resume automatically 4 s after the last scroll once playback is running.
  $effect(() => {
    if (following || popoverOpen || player.state !== "playing" || !lines.length) return;
    const elapsed = scrolledAt ? performance.now() - scrolledAt : 0;
    const timer = setTimeout(resumeFollow, Math.max(0, AUTO_RESUME_MS - elapsed));
    return () => clearTimeout(timer);
  });

  $effect(() => () => {
    if (copyTimer) clearTimeout(copyTimer);
    cancelFlip();
  });

  // Close popover on outside click.
  $effect(() => {
    if (!popoverOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target || !wrapEl) return;
      if (target instanceof HTMLElement && target.closest(".popover, .aa-btn, .empty-find")) return;
      closePopover(false);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  });

  function rebuildDomCache(box: HTMLElement, sheet: Line[]) {
    cancelFlip();
    allRows = [...box.querySelectorAll<HTMLElement>(":scope > .lrow")];
    rowEls = new Array(sheet.length);
    btnEls = new Array(sheet.length);
    rowOrderByLine = new Array(sheet.length);
    wordEntries = new Array(sheet.length);
    extraIndices = new Set(overlapLines(sheet));
    gapEntries = [];

    for (let oi = 0; oi < allRows.length; oi++) {
      const row = allRows[oi];
      if (row.dataset.line !== undefined) {
        const li = Number(row.dataset.line);
        const line = sheet[li];
        if (!line) continue;
        rowEls[li] = row;
        rowOrderByLine[li] = oi;
        const btn = row.querySelector<HTMLElement>(".line");
        if (btn) btnEls[li] = btn;

        const spans = row.querySelectorAll<HTMLElement>(".word");
        const words = line.words ?? [];
        const entries: WordEntry[] = [];
        for (let wi = 0; wi < spans.length && wi < words.length; wi++) {
          const w = words[wi];
          entries.push({
            el: spans[wi],
            time: w.time,
            end: w.end,
            held: isHeldWord(w.time, w.end, w.parts),
            parts: w.parts,
            fill: -1,
            lift: -1,
            glow: -1,
          });
        }
        wordEntries[li] = entries;
      } else if (row.dataset.gap !== undefined) {
        const gapEl = row.querySelector<HTMLElement>(".gap");
        if (!gapEl) continue;
        gapEntries.push({
          rowEl: row,
          gapEl,
          dots: [...gapEl.querySelectorAll<HTMLElement>(".dot")],
          start: Number(row.dataset.start),
          end: Number(row.dataset.end),
          orderIdx: oi,
        });
      }
    }
  }

  function resetLineWords(li: number) {
    for (const w of wordEntries[li] ?? []) {
      if (w.lift !== 0) {
        w.lift = 0;
        w.el.style.setProperty("--lift", "0");
      }
      if (w.glow !== 0) {
        w.glow = 0;
        w.el.style.filter = "";
      }
    }
  }

  function paintLineRange(
    sheet: Line[],
    activeIdx: number,
    prevIdx: number,
    effPos: number,
    isReading: boolean,
    isStage: boolean,
    reduced: boolean,
    full: boolean,
  ) {
    const paintOne = (i: number) => {
      const btn = btnEls[i];
      const line = sheet[i];
      if (!btn || !line) return;
      const d = activeIdx < 0 ? i + 1 : i - activeIdx;
      const isActive = i === activeIdx || (extraIndices.has(i) && isLive(line, effPos));
      const op = isActive ? 1 : lineOpacity(d, isReading);
      const bl = isActive ? 0 : lineBlur(d, isStage, isReading, reduced);
      btn.style.opacity = String(op);
      btn.style.filter = bl > 0 ? `blur(${bl}px)` : "";
      btn.classList.toggle("active", isActive);
      if (i === activeIdx) btn.setAttribute("aria-current", "true");
      else btn.removeAttribute("aria-current");
      if (!isActive) resetLineWords(i);
    };

    if (full) {
      for (let i = 0; i < sheet.length; i++) paintOne(i);
      return;
    }

    const touched = new Set<number>();
    const addWindow = (center: number) => {
      const lo = Math.max(0, center - 6);
      const hi = Math.min(sheet.length - 1, center + 6);
      for (let i = lo; i <= hi; i++) touched.add(i);
    };
    if (prevIdx >= 0) addWindow(prevIdx);
    if (activeIdx >= 0) addWindow(activeIdx);
    else addWindow(0);
    for (const i of extraIndices) touched.add(i);
    for (const i of touched) paintOne(i);
  }

  function paintWordsForLine(li: number, effPos: number, reduced: boolean) {
    const entries = wordEntries[li];
    if (!entries?.length) return;
    for (let i = 0; i < entries.length; i++) {
      const w = entries[i];
      const f = wordFill(effPos, w.time, w.end, w.parts);
      if (Math.abs(f - w.fill) >= 0.002 || ((f === 0 || f === 1) && f !== w.fill)) {
        w.fill = f;
        w.el.style.setProperty("--fill", f.toFixed(4));
      }
      const l = reduced ? 0 : wordLift(effPos, w.time, w.end);
      if (Math.abs(l - w.lift) >= 0.005 || ((l === 0 || l === 1) && l !== w.lift)) {
        w.lift = l;
        w.el.style.setProperty("--lift", l.toFixed(4));
      }
      if (w.held) {
        const g = reduced ? 0 : wordGlow(effPos, w.time, w.end, w.parts);
        if (Math.abs(g - w.glow) >= 0.015 || (g === 0 && w.glow !== 0)) {
          w.glow = g;
          w.el.style.filter =
            g > 0.02
              ? `drop-shadow(0 0 ${(g * 12).toFixed(1)}px color-mix(in srgb, var(--text) ${Math.round(g * 48)}%, transparent))`
              : "";
        }
      }
    }
  }

  function paintActiveWords(sheet: Line[], activeIdx: number, effPos: number, reduced: boolean) {
    if (activeIdx >= 0) paintWordsForLine(activeIdx, effPos, reduced);
    for (const bi of extraIndices) {
      if (bi === activeIdx) continue;
      const on = isLive(sheet[bi], effPos);
      const btn = btnEls[bi];
      if (!btn) continue;
      const wasOn = btn.classList.contains("active");
      if (on !== wasOn) {
        btn.classList.toggle("active", on);
        if (on) {
          btn.style.opacity = "1";
          btn.style.filter = "";
        } else {
          const d = activeIdx < 0 ? bi + 1 : bi - activeIdx;
          const isRead = untrack(() => reading);
          const isStg = untrack(() => stage);
          btn.style.opacity = String(lineOpacity(d, isRead));
          const bl = lineBlur(d, isStg, isRead, reduced);
          btn.style.filter = bl > 0 ? `blur(${bl}px)` : "";
          resetLineWords(bi);
        }
      }
      if (on) paintWordsForLine(bi, effPos, reduced);
    }
  }

  function paintGaps(effPos: number, reduced: boolean): number {
    let activeGap = -1;
    for (let gi = 0; gi < gapEntries.length; gi++) {
      const g = gapEntries[gi];
      const st = gapState(effPos, g.start, g.end);
      if (g.rowEl.hidden === st.active) g.rowEl.hidden = !st.active;
      if (!st.active) continue;
      activeGap = gi;
      const closeScale = reduced ? 1 : 1 - 0.35 * st.closing;
      g.gapEl.style.opacity = (1 - st.closing).toFixed(3);
      g.gapEl.style.transform = `scale(${closeScale.toFixed(3)})`;
      for (let di = 0; di < g.dots.length; di++) {
        const dot = g.dots[di];
        const fill = st.dots[di] ?? 0;
        const breathe = reduced ? 0 : Math.sin(effPos * 2.6 + di * 0.9) * 0.08;
        const sc = 0.82 + 0.3 * fill + breathe;
        dot.style.opacity = (0.28 + 0.72 * fill).toFixed(3);
        dot.style.transform = `scale(${sc.toFixed(3)})`;
      }
    }
    return activeGap;
  }

  function anchorOrderFor(lineIdx: number, gapIdx: number): { row: HTMLElement | null; orderIdx: number } {
    if (gapIdx >= 0 && gapEntries[gapIdx]) {
      return { row: gapEntries[gapIdx].rowEl, orderIdx: gapEntries[gapIdx].orderIdx };
    }
    if (lineIdx >= 0 && rowEls[lineIdx]) {
      return { row: rowEls[lineIdx], orderIdx: rowOrderByLine[lineIdx] };
    }
    if (allRows.length) {
      return { row: allRows[0], orderIdx: 0 };
    }
    return { row: null, orderIdx: 0 };
  }

  /**
   * Jump scrollTop immediately and FLIP only visible rows from their current screen Y
   * (including any mid-flight transform) to their new resting position with per-line cascade.
   */
  function moveToAnchor(
    box: HTMLElement,
    targetRow: HTMLElement,
    targetOrderIdx: number,
    prevOrderIdx: number,
    animate: boolean,
  ) {
    const reduced = prefersReducedMotion();
    const maxScroll = Math.max(0, box.scrollHeight - box.clientHeight);
    const nextTop = Math.min(maxScroll, anchorScrollTop(targetRow.offsetTop, targetRow.offsetHeight, box.clientHeight));

    const travel = Math.abs(nextTop - box.scrollTop);
    // a glide across many screens would only streak
    if (!animate || reduced || travel < 0.5 || travel > box.clientHeight * 1.5) {
      cancelFlip();
      box.scrollTop = nextTop;
      return;
    }

    const boxRect = box.getBoundingClientRect();
    const pad = Math.max(160, boxRect.height * 0.45);
    const viewLo = boxRect.top - pad;
    const viewHi = boxRect.bottom + pad;

    // Only measure rows near the old and new anchors so 400-line sheets stay O(visible).
    const lo = Math.max(0, Math.min(prevOrderIdx, targetOrderIdx) - 22);
    const hi = Math.min(allRows.length - 1, Math.max(prevOrderIdx, targetOrderIdx) + 22);

    const before: Array<{ row: HTMLElement; orderIdx: number; top: number }> = [];
    for (let oi = lo; oi <= hi; oi++) {
      const row = allRows[oi];
      if (!row || row.hidden) continue;
      before.push({ row, orderIdx: oi, top: row.getBoundingClientRect().top });
    }

    cancelFlip();
    box.scrollTop = nextTop;

    const direction: 1 | -1 = targetOrderIdx >= prevOrderIdx ? 1 : -1;
    for (let k = 0; k < before.length; k++) {
      const item = before[k];
      const afterTop = item.row.getBoundingClientRect().top;
      const visibleBefore = item.top >= viewLo && item.top <= viewHi;
      const visibleAfter = afterTop >= viewLo && afterTop <= viewHi;
      if (!visibleBefore && !visibleAfter) continue;
      const dy = item.top - afterTop;
      if (Math.abs(dy) < 0.5) continue;
      const delay = flipDelay(item.orderIdx, targetOrderIdx, direction);
      const anim = item.row.animate(
        [{ transform: `translate3d(0, ${dy.toFixed(2)}px, 0)` }, { transform: "translate3d(0, 0, 0)" }],
        { duration: 600, delay, easing: FLIP_EASING, fill: "backwards" },
      );
      activeAnims.set(item.row, anim);
      const cleanup = () => {
        if (activeAnims.get(item.row) === anim) activeAnims.delete(item.row);
      };
      anim.onfinish = cleanup;
      anim.oncancel = cleanup;
    }
  }

  function syncAt(box: HTMLElement, sheet: Line[], rawPos: number, isSeek: boolean, fullRepaint = false) {
    const eff = applyTimingShift(rawPos, untrack(() => timingShift));
    const reduced = prefersReducedMotion();
    const isReading = untrack(() => reading);
    const isStage = untrack(() => stage);

    const prevLine = curActive;
    const prevGap = curGap;
    const prevAnchor = anchorOrderFor(prevLine, prevGap);

    const nextGap = paintGaps(eff, reduced);
    const nextLine = lineAt(sheet, eff);

    const lineChanged = nextLine !== prevLine || nextGap !== prevGap;
    if (lineChanged || fullRepaint) {
      paintLineRange(sheet, nextLine, prevLine, eff, isReading, isStage, reduced, fullRepaint);
    }

    paintActiveWords(sheet, nextLine, eff, reduced);

    if ((lineChanged || isSeek) && untrack(() => following)) {
      const nextAnchor = anchorOrderFor(nextLine, nextGap);
      if (nextAnchor.row) {
        const shouldFlip = (!isSeek || glide) && (prevLine >= 0 || prevGap >= 0);
        glide = false;
        moveToAnchor(box, nextAnchor.row, nextAnchor.orderIdx, prevAnchor.orderIdx, shouldFlip);
      }
    }

    curActive = nextLine;
    curGap = nextGap;
  }

  // Rebuild DOM cache when the lyric sheet mounts or changes.
  $effect(() => {
    const box = listEl;
    const sheet = lines;
    if (!box || !sheet.length) {
      cancelFlip();
      allRows = [];
      rowEls = [];
      btnEls = [];
      wordEntries = [];
      extraIndices = new Set();
      gapEntries = [];
      curActive = -1;
      curGap = -1;
      return;
    }
    rebuildDomCache(box, sheet);
    curActive = -1;
    curGap = -1;
    pendingSeek = true;
    const now = performance.now();
    const pos = untrack(() => player.pos);
    const playing = untrack(() => player.state === "playing");
    pushEnginePos(smoother, pos, now, playing, true);
    syncAt(box, sheet, pos, true, true);
  });

  // Repaint opacity/blur immediately when reading mode, stage/panel, or text size changes.
  $effect(() => {
    const box = listEl;
    const sheet = lines;
    const isReading = reading;
    const isStage = stage;
    const _size = textSize;
    if (!box || !sheet.length) return;
    const eff = applyTimingShift(smoother.pos, untrack(() => timingShift));
    paintLineRange(sheet, curActive, curActive, eff, isReading, isStage, prefersReducedMotion(), true);
    // a new text size moves every line
    untrack(() => reanchor());
  });

  // A window or panel resize moves the anchor too.
  $effect(() => {
    const box = listEl;
    if (!box || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => reanchor());
    observer.observe(box);
    return () => observer.disconnect();
  });

  // Repaint & re-anchor immediately when the user nudges the timing shift.
  $effect(() => {
    const _shift = timingShift;
    const box = listEl;
    const sheet = lines;
    if (!box || !sheet.length) return;
    syncAt(box, sheet, smoother.pos, true, true);
  });

  // Feed engine position events into the smoother (detecting seeks vs uneven 100-250 ms ticks).
  $effect(() => {
    const pos = player.pos;
    const playing = player.state === "playing";
    const box = listEl;
    const sheet = lines;
    // hidden and playing: the visibility handler resyncs on return
    if (!box || !sheet.length || (playing && document.visibilityState !== "visible")) return;
    const now = performance.now();
    const { pos: nextPos, jumped } = pushEnginePos(smoother, pos, now, playing, pendingSeek);
    pendingSeek = false;
    if (jumped || !playing) {
      syncAt(box, sheet, nextPos, jumped, false);
    }
  });

  // Single rAF loop, active only while playing, visible, and showing timed lyrics.
  $effect(() => {
    const box = listEl;
    const sheet = lines;
    const playing = player.state === "playing";
    if (!box || !sheet.length || !playing) return;

    let raf = 0;
    let stopped = false;

    const tickFrame = (now: number) => {
      if (stopped) return;
      if (document.visibilityState !== "visible" || player.state !== "playing") {
        raf = 0;
        return;
      }
      const t = stepSmoother(smoother, now, true);
      syncAt(box, sheet, t, false, false);
      raf = requestAnimationFrame(tickFrame);
    };

    const onVis = () => {
      if (document.visibilityState === "visible" && player.state === "playing" && !raf && !stopped) {
        const now = performance.now();
        pushEnginePos(smoother, player.pos, now, true, true);
        syncAt(box, sheet, smoother.pos, true, false);
        raf = requestAnimationFrame(tickFrame);
      }
    };
    document.addEventListener("visibilitychange", onVis);

    if (document.visibilityState === "visible") {
      smoother.lastNow = performance.now();
      raf = requestAnimationFrame(tickFrame);
    }

    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVis);
    };
  });

  function reanchor() {
    const box = listEl;
    if (!box || !following || !lines.length) return;
    const { row, orderIdx } = anchorOrderFor(curActive, curGap);
    if (row) moveToAnchor(box, row, orderIdx, orderIdx, false);
  }

  function pauseFollow() {
    if (!lines.length) return;
    cancelFlip();
    scrolledAt = performance.now();
    following = false;
  }

  // Up and Down move from line to line (Enter seeks); the other scroll keys scroll the sheet.
  function onSheetKeyDown(e: KeyboardEvent) {
    if (!SCROLL_KEYS.has(e.key)) return;
    if (!lines.length) {
      // untimed words scroll natively; without the stop the arrows change the volume instead
      if (plain && (e.key === "ArrowUp" || e.key === "ArrowDown")) e.stopPropagation();
      return;
    }
    // Space on a line button is that button's click
    if (e.key === " " && e.target !== listEl) return;
    pauseFollow();
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    e.stopPropagation();
    const at = btnEls.indexOf(e.target as HTMLElement);
    const step = e.key === "ArrowUp" ? -1 : 1;
    const next = at < 0 ? Math.max(0, curActive) : Math.min(lines.length - 1, Math.max(0, at + step));
    btnEls[next]?.focus({ preventScroll: true });
    btnEls[next]?.scrollIntoView({ block: "center" });
  }

  function resumeFollow() {
    following = true;
    const box = listEl;
    if (!box || !lines.length) return;
    const target = anchorOrderFor(curActive, curGap);
    if (target.row) moveToAnchor(box, target.row, target.orderIdx, target.orderIdx, true);
  }

  function seekToLine(time: number) {
    following = true;
    pendingSeek = true;
    glide = true;
    seek(seekTimeForLine(time, timingShift));
  }

  function setSize(next: TextSize) {
    textSize = next;
    saveTextSize(next);
  }

  function nudgeTiming(delta: number) {
    const next = stepTimingShift(timingShift, delta);
    timingShift = next;
    if (track) saveTimingShift(track, next);
  }

  function resetTiming() {
    timingShift = 0;
    if (track) saveTimingShift(track, 0);
  }

  async function copyLyrics() {
    const text = plain || lines.map((l) => l.text).join("\n");
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
      if (copyTimer) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copied = false;
      }, 1500);
    } catch {
      // clipboard unavailable in restricted environments
    }
  }

  async function runSearch(query: string) {
    if (!online.enabled) {
      candidates = [];
      searchError = null;
      searching = false;
      return;
    }
    const q = query.trim();
    if (!q) {
      candidates = [];
      searchError = null;
      return;
    }
    const seq = ++searchSeq;
    searching = true;
    searchError = null;
    try {
      const hits = await searchLyrics(q);
      if (seq !== searchSeq) return;
      candidates = hits;
    } catch {
      if (seq !== searchSeq) return;
      searchError = "Could not reach LRCLIB.";
      candidates = [];
    } finally {
      if (seq === searchSeq) searching = false;
    }
  }

  async function openFind() {
    popoverOpen = true;
    popoverView = "find";
    if (!searchQuery && track) {
      searchQuery = lyricsSearchQuery(track);
    }
    await tick();
    if (searchInputEl) {
      searchInputEl.focus();
      searchInputEl.setSelectionRange(0, 0);
      searchInputEl.scrollLeft = 0;
    }
    if (online.enabled && searchQuery) {
      runSearch(searchQuery);
    }
  }

  function togglePopover() {
    if (popoverOpen) {
      closePopover(true);
    } else {
      popoverView = "menu";
      popoverOpen = true;
    }
  }

  function closePopover(restoreFocus = true) {
    popoverOpen = false;
    popoverView = "menu";
    if (restoreFocus) aaBtnEl?.focus();
  }

  function onPopoverKeyDown(e: KeyboardEvent) {
    if (popoverOpen && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closePopover(true);
    }
  }

  async function pickCandidate(item: LyricsCandidate) {
    if (!track || savingChoice) return;
    const path = track;
    savingChoice = true;
    try {
      const saved = await saveLyricsChoice(path, item);
      if (track !== path) return;
      lyrics = saved;
      // A newly chosen sheet carries its own timing, so clear any old shift for this song.
      if (timingShift !== 0) {
        timingShift = 0;
        saveTimingShift(path, 0);
      }
      following = true;
      closePopover(true);
    } finally {
      savingChoice = false;
    }
  }

  function onSearchSubmit(e: SubmitEvent) {
    e.preventDefault();
    runSearch(searchQuery);
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="lyrics-wrap"
  class:stage
  class:panel={!stage}
  class:popover-open={popoverOpen}
  style:--lyric-scale={String(scaleVal)}
  bind:this={wrapEl}
  data-lyrics-popover={popoverOpen || undefined}
  onpointerenter={() => (hovering = true)}
  onpointerleave={() => (hovering = false)}
  onkeydown={onPopoverKeyDown}
>
  {#if track}
    <button
      type="button"
      class="aa-btn"
      bind:this={aaBtnEl}
      aria-label="Lyrics options"
      aria-expanded={popoverOpen}
      aria-haspopup="dialog"
      onclick={togglePopover}
    >
      Aa
    </button>
  {/if}

  {#if popoverOpen}
    <div
      class="popover"
      class:wide={popoverView === "find"}
      role="dialog"
      aria-label={popoverView === "find" ? "Find lyrics" : "Lyrics options"}
      tabindex="-1"
      {@attach (el: HTMLElement) => el.focus({ preventScroll: true })}
    >
      {#if popoverView === "menu"}
        <div class="pop-section">
          <span class="pop-label">Text size</span>
          <div class="seg" role="group" aria-label="Text size">
            {#each [["s", "S"], ["m", "M"], ["l", "L"]] as const as [val, label] (val)}
              <button
                type="button"
                class:on={textSize === val}
                aria-pressed={textSize === val}
                onclick={() => setSize(val)}
              >
                {label}
              </button>
            {/each}
          </div>
        </div>

        {#if lines.length}
          <div class="pop-section">
            <div class="pop-row">
              <span class="pop-label">Timing</span>
              <span class="timing-val">{formatTimingShift(timingShift)}</span>
            </div>
            <div class="timing-controls">
              <button
                type="button"
                class="pop-chip"
                onclick={() => nudgeTiming(-TIMING_STEP)}
                aria-label="Lyrics earlier by 0.25 seconds"
              >
                <Minus size={13} aria-hidden="true" />
                <span>Earlier</span>
              </button>
              <button
                type="button"
                class="pop-chip"
                onclick={() => nudgeTiming(TIMING_STEP)}
                aria-label="Lyrics later by 0.25 seconds"
              >
                <Plus size={13} aria-hidden="true" />
                <span>Later</span>
              </button>
              <button
                type="button"
                class="pop-chip icon-only"
                disabled={timingShift === 0}
                onclick={resetTiming}
                aria-label="Reset timing"
                title="Reset timing"
              >
                <RotateCcw size={13} aria-hidden="true" />
              </button>
            </div>
          </div>
        {/if}

        <div class="pop-actions">
          <button type="button" class="pop-action" disabled={!hasAnyLyrics} onclick={copyLyrics}>
            {#if copied}
              <Check size={14} aria-hidden="true" />
              <span>Copied</span>
            {:else}
              <Copy size={14} aria-hidden="true" />
              <span>Copy lyrics</span>
            {/if}
          </button>
          <button type="button" class="pop-action" onclick={openFind}>
            <Search size={14} aria-hidden="true" />
            <span>{hasAnyLyrics ? "Find other lyrics" : "Find lyrics"}</span>
          </button>
        </div>
      {:else}
        <div class="find-head">
          <button
            type="button"
            class="find-nav"
            aria-label="Back to lyrics options"
            onclick={() => (popoverView = "menu")}
          >
            <ArrowLeft size={14} aria-hidden="true" />
          </button>
          <span class="find-title">Find lyrics</span>
          <button
            type="button"
            class="find-nav"
            aria-label="Close"
            onclick={() => closePopover(true)}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>

        {#if !online.enabled}
          <p class="find-note">Online lookups are off. Turn them on in Settings to search LRCLIB.</p>
        {:else}
          <form class="find-form" onsubmit={onSearchSubmit}>
            <input
              type="search"
              class="find-input"
              bind:this={searchInputEl}
              bind:value={searchQuery}
              placeholder="Artist, title, or album"
              aria-label="Search LRCLIB"
            />
            <button type="submit" class="find-submit" disabled={searching || !searchQuery.trim()}>
              Search
            </button>
          </form>

          {#if lyrics?.hasOwnFile}
            <p class="find-own-note">
              This song has its own .lrc or .ttml file, which will load again next time.
            </p>
          {/if}

          <div class="find-list">
            {#if searching}
              <p class="find-note">Searching…</p>
            {:else if searchError}
              <p class="find-note">{searchError}</p>
            {:else if !candidates.length}
              <p class="find-note">No matching lyrics found.</p>
            {:else}
              {#each candidates as item, i (i)}
                <button
                  type="button"
                  class="cand"
                  disabled={savingChoice}
                  onclick={() => pickCandidate(item)}
                >
                  <span class="cand-main">
                    <span class="cand-title">{item.title || "Untitled"}</span>
                    <span class="cand-sub">
                      {item.artist || "Unknown Artist"}{#if item.album} · {item.album}{/if}
                    </span>
                  </span>
                  <span class="cand-meta">
                    {#if item.duration != null}
                      <span class="cand-len">{fmt(item.duration)}</span>
                    {/if}
                    <span class="cand-tag" class:synced={item.hasTimes}>
                      {item.hasTimes ? "Synced" : "Plain"}
                    </span>
                  </span>
                </button>
              {/each}
            {/if}
          </div>
        {/if}
      {/if}
    </div>
  {/if}

  <!-- One Tab stop for the whole sheet (arrow keys scroll it); synced lines still seek on click. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div
    class="sheet"
    class:synced={lines.length > 0}
    class:plain-mode={!lines.length && !!plain}
    bind:this={listEl}
    role="region"
    aria-label="Lyrics"
    tabindex="0"
    onwheel={pauseFollow}
    ontouchmove={pauseFollow}
    onkeydown={onSheetKeyDown}
    onfocus={() => (focused = true)}
    onblur={() => (focused = false)}
  >
    {#if !track}
      <div class="empty-state">
        <p class="status">No song playing.</p>
      </div>
    {:else if pending}
      {#if slow}
        <div class="empty-state" role="status">
          <p class="status">Looking up lyrics…</p>
        </div>
      {/if}
    {:else if failed}
      <div class="empty-state" role="alert">
        <p class="status">Couldn’t load lyrics.</p>
        <button type="button" class="btn empty-find" onclick={() => attempt++}>Retry</button>
      </div>
    {:else if lines.length}
      <div class="spacer-top" aria-hidden="true"></div>
      {#if introGap}
        <div class="lrow gap-row" data-gap="intro" data-start={introGap.start} data-end={introGap.end} hidden>
          <div class="gap" aria-hidden="true">
            <span class="dot"></span><span class="dot"></span><span class="dot"></span>
          </div>
        </div>
      {/if}
      {#each lines as line, i (i)}
        {@const rtl = rtlFlags[i]}
        {@const rightAligned = line.agent === "second" || rtl}
        <div class="lrow" class:bg-row={line.background} data-line={i}>
          <button
            type="button"
            class="line"
            class:duet={hasDuet}
            class:second={line.agent === "second"}
            class:bg={line.background}
            class:rtl
            class:right={rightAligned}
            class:worded={!!line.words?.length}
            dir={rtl ? "rtl" : "ltr"}
            tabindex="-1"
            onclick={() => seekToLine(line.time)}
          >
            {#if line.words?.length}
              {#each line.words as word, wi (wi)}
                <span class="word" class:held={isHeldWord(word.time, word.end, word.parts)}>{word.text}</span>{wi < line.words.length - 1 ? " " : ""}
              {/each}
            {:else}
              {line.text}
            {/if}
          </button>
        </div>
        {@const gap = lineGaps[i]}
        {#if gap}
          <div class="lrow gap-row" data-gap={i} data-start={gap.start} data-end={gap.end} hidden>
            <div class="gap" class:right={line.agent === "second"} aria-hidden="true">
              <span class="dot"></span><span class="dot"></span><span class="dot"></span>
            </div>
          </div>
        {/if}
      {/each}
      {#if showCredit}
        <p class="credit">Lyrics from LRCLIB</p>
      {/if}
      <div class="spacer-bottom" aria-hidden="true"></div>
    {:else if plain}
      <div class="plain" dir="auto">{plain}</div>
      {#if showCredit}
        <p class="credit plain-credit">Lyrics from LRCLIB</p>
      {/if}
    {:else if lyrics?.instrumental}
      <div class="empty-state">
        <p class="status">Instrumental</p>
        <button type="button" class="btn empty-find" onclick={openFind}>Find lyrics</button>
      </div>
    {:else}
      <div class="empty-state">
        <p class="status">{online.enabled ? "No lyrics for this song." : "Online lookups are off."}</p>
        <button type="button" class="btn empty-find" onclick={openFind}>
          Find lyrics
        </button>
      </div>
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
    --lyric-size: clamp(28px, 3.4cqw, 54px);
    /* clearly more than the space between the rows of one wrapped line */
    --line-gap: calc(var(--lyric-size) * var(--lyric-scale, 1) * 0.65);
  }
  .lyrics-wrap.panel {
    --lyric-size: 22px;
  }

  .sheet {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    display: flex;
    flex-direction: column;
    gap: var(--line-gap);
    padding: 16px 8px 48px 2px;
    outline: none;
    scrollbar-width: none;
  }
  .sheet::-webkit-scrollbar {
    display: none;
  }
  .sheet.synced {
    padding: 0 12px 0 2px;
    -webkit-mask-image: linear-gradient(to bottom, transparent 0%, #000 12%, #000 84%, transparent 100%);
    mask-image: linear-gradient(to bottom, transparent 0%, #000 12%, #000 84%, transparent 100%);
  }
  /* Space above and below lets the first and last lines sit at the 38% anchor. */
  .spacer-top {
    flex: 0 0 36%;
    min-height: 36%;
    pointer-events: none;
  }
  .spacer-bottom {
    flex: 0 0 56%;
    min-height: 56%;
    pointer-events: none;
  }
  .sheet.plain-mode {
    padding: 20px 12px 48px 2px;
  }
  .sheet:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    border-radius: var(--radius-small);
  }

  /* not "row": app.css sizes that for the track lists */
  .lrow {
    flex: none;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .lrow[hidden] {
    display: none;
  }
  .lrow.bg-row {
    /* Keep background vocals tucked closely beneath their parent line. */
    margin-top: calc(var(--line-gap) * -0.75);
  }

  .line {
    all: unset;
    display: block;
    box-sizing: border-box;
    width: 100%;
    padding: 2px 0;
    font-family: var(--font-display, var(--font));
    font-size: calc(var(--lyric-size) * var(--lyric-scale, 1));
    font-weight: 700;
    line-height: 1.16;
    letter-spacing: -0.02em;
    text-wrap: balance;
    color: var(--text);
    cursor: pointer;
    overflow-wrap: anywhere;
    transform-origin: left center;
    transform: scale(0.97);
    transition:
      opacity 250ms ease,
      transform 320ms cubic-bezier(0.22, 1, 0.36, 1),
      filter 260ms ease;
  }
  .line.right {
    transform-origin: right center;
  }
  .line.second {
    text-align: right;
    padding-left: 10%;
  }
  .line.duet:not(.second):not(.rtl) {
    padding-right: 10%;
  }
  .line.rtl {
    text-align: right;
  }
  .line:global(.active) {
    transform: scale(1);
    color: var(--text);
  }
  .line:focus-visible {
    outline: 2px solid var(--accent);
    border-radius: var(--radius-small);
    opacity: 1 !important;
    filter: none !important;
  }
  .line:hover {
    opacity: 1 !important;
  }
  .line.bg {
    font-size: max(15px, calc(var(--lyric-size) * var(--lyric-scale, 1) * 0.6));
    line-height: 1.28;
    letter-spacing: -0.01em;
  }

  .word {
    display: inline-block;
    /* Vertical room prevents ascender/descender clipping with background-clip: text on WebKit. */
    padding: 0.08em 0;
    margin: -0.08em 0;
    transform: translate3d(0, calc(var(--lift, 0) * -2px), 0);
  }
  .line.worded:global(.active) .word {
    --w-ink: var(--text);
    --w-dim: color-mix(in srgb, var(--text) 64%, transparent);
    background-image: linear-gradient(
      to right,
      var(--w-ink) calc(var(--fill, 0) * 100% + var(--fill, 0) * 0.6em - 0.6em),
      var(--w-dim) calc(var(--fill, 0) * 100% + var(--fill, 0) * 0.6em)
    );
    -webkit-background-clip: text;
    background-clip: text;
    -webkit-text-fill-color: transparent;
    color: transparent;
  }
  .line.worded.rtl:global(.active) .word {
    background-image: linear-gradient(
      to left,
      var(--w-ink) calc(var(--fill, 0) * 100% + var(--fill, 0) * 0.6em - 0.6em),
      var(--w-dim) calc(var(--fill, 0) * 100% + var(--fill, 0) * 0.6em)
    );
  }

  .gap {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    padding: 12px 2px;
    transform-origin: left center;
  }
  .gap.right {
    align-self: flex-end;
    transform-origin: right center;
  }
  .dot {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--text);
    opacity: 0.28;
    will-change: transform, opacity;
  }
  .lyrics-wrap.panel .dot {
    width: 9px;
    height: 9px;
  }

  .plain {
    white-space: pre-wrap;
    max-width: 48ch;
    font-family: var(--font-display, var(--font));
    font-size: calc(clamp(18px, 2.2cqw, 28px) * var(--lyric-scale, 1));
    font-weight: 450;
    line-height: 1.5;
    color: var(--text);
    overflow-wrap: anywhere;
  }
  .lyrics-wrap.panel .plain {
    font-size: calc(16px * var(--lyric-scale, 1));
  }

  .credit {
    margin: 28px 0 0;
    font-family: var(--font);
    font-size: 12px;
    font-weight: 400;
    color: var(--faint);
    opacity: 0.8;
  }
  .plain-credit {
    margin-top: 24px;
  }

  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    justify-content: center;
    gap: 14px;
    min-height: 40%;
    padding: 24px 2px;
  }
  .status {
    margin: 0;
    font-family: var(--font-display, var(--font));
    font-size: 24px;
    font-weight: 700;
    color: var(--muted);
  }
  .lyrics-wrap.panel .status {
    font-size: 17px;
  }
  .empty-find {
    height: 32px;
    padding: 0 14px;
    font-size: var(--fs-small);
    font-weight: 600;
  }

  .aa-btn {
    position: absolute;
    top: 6px;
    right: 6px;
    z-index: 4;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 30px;
    min-width: 34px;
    padding: 0 9px;
    border: 1px solid var(--rule);
    border-radius: var(--radius-control);
    background: var(--overlay);
    color: var(--text);
    font-family: var(--font);
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    opacity: 0;
    transition: opacity 150ms ease, background 120ms ease;
  }
  .lyrics-wrap:hover .aa-btn,
  .lyrics-wrap:focus-within .aa-btn,
  .lyrics-wrap.popover-open .aa-btn {
    opacity: 1;
  }
  .aa-btn:hover {
    background: var(--raised);
  }

  .popover {
    position: absolute;
    top: 42px;
    right: 6px;
    z-index: 6;
    display: flex;
    flex-direction: column;
    gap: 12px;
    width: min(260px, calc(100% - 12px));
    max-height: min(420px, calc(100% - 52px));
    box-sizing: border-box;
    padding: 12px;
    border: 1px solid var(--rule);
    border-radius: var(--radius-row);
    background: var(--overlay);
    color: var(--text);
    box-shadow: 0 10px 28px light-dark(#0002, #0009);
    font-family: var(--font);
    font-size: 13px;
  }
  .popover.wide {
    width: min(340px, calc(100% - 12px));
  }
  .pop-section {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .pop-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .pop-label {
    font-size: var(--fs-small);
    font-weight: 500;
    color: var(--muted);
  }
  .timing-val {
    font-family: var(--font-num);
    font-size: var(--fs-small);
    color: var(--text);
  }
  .seg {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 3px;
    padding: 3px;
    border-radius: var(--radius-control);
    background: var(--surface);
  }
  .seg button {
    height: 28px;
    border: none;
    border-radius: calc(max(0px, var(--radius-control) - 2px));
    background: none;
    color: var(--muted);
    font-size: var(--fs-small);
    font-weight: 600;
    cursor: pointer;
  }
  .seg button.on {
    background: var(--raised);
    color: var(--text);
  }
  .seg button:hover:not(.on) {
    color: var(--text);
  }

  .timing-controls {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .pop-chip {
    flex: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: 30px;
    padding: 0 8px;
    border: 1px solid var(--rule);
    border-radius: var(--radius-control);
    background: var(--surface);
    color: var(--text);
    font-size: var(--fs-small);
    font-weight: 500;
    cursor: pointer;
  }
  .pop-chip.icon-only {
    flex: none;
    width: 30px;
    padding: 0;
  }
  .pop-chip:hover:not(:disabled) {
    background: var(--raised);
  }
  .pop-chip:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .pop-actions {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-top: 8px;
    border-top: 1px solid var(--rule);
  }
  .pop-action {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: 32px;
    padding: 0 8px;
    border: none;
    border-radius: var(--radius-control);
    background: none;
    color: var(--text);
    font-size: 13px;
    text-align: left;
    cursor: pointer;
  }
  .pop-action:hover:not(:disabled) {
    background: var(--surface);
  }
  .pop-action:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .find-head {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .find-title {
    flex: 1;
    font-size: 13px;
    font-weight: 600;
  }
  .find-nav {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    padding: 0;
    border: none;
    border-radius: var(--radius-small);
    background: none;
    color: var(--muted);
    cursor: pointer;
  }
  .find-nav:hover {
    background: var(--surface);
    color: var(--text);
  }
  .find-form {
    display: flex;
    gap: 6px;
  }
  .find-input {
    flex: 1;
    min-width: 0;
    height: 32px;
    padding: 0 10px;
    border: 1px solid var(--control);
    border-radius: var(--radius-control);
    background: var(--surface);
    color: var(--text);
    font-size: 13px;
  }
  .find-submit {
    flex: none;
    height: 32px;
    padding: 0 12px;
    border: 1px solid var(--primary);
    border-radius: var(--radius-control);
    background: var(--primary);
    color: var(--on-primary);
    font-size: var(--fs-small);
    font-weight: 600;
    cursor: pointer;
  }
  .find-submit:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .find-own-note {
    margin: 0;
    padding: 6px 8px;
    border-radius: var(--radius-small);
    background: var(--surface);
    font-size: var(--fs-small);
    line-height: 1.4;
    color: var(--muted);
  }
  .find-note {
    margin: 4px 0;
    font-size: var(--fs-small);
    color: var(--muted);
    line-height: 1.45;
  }
  .find-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-height: 0;
    overflow-y: auto;
    max-height: 260px;
  }
  .cand {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    width: 100%;
    padding: 8px;
    border: 1px solid transparent;
    border-radius: var(--radius-control);
    background: none;
    color: var(--text);
    text-align: left;
    cursor: pointer;
  }
  .cand:hover:not(:disabled) {
    background: var(--surface);
    border-color: var(--rule);
  }
  .cand:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .cand-main {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    flex: 1;
  }
  .cand-title {
    font-size: 13px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cand-sub {
    font-size: var(--fs-small);
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cand-meta {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 3px;
    flex: none;
  }
  .cand-len {
    font-family: var(--font-num);
    font-size: 11px;
    color: var(--muted);
  }
  .cand-tag {
    padding: 1px 6px;
    border-radius: var(--radius-small);
    background: var(--surface);
    font-size: 11px;
    font-weight: 500;
    color: var(--muted);
  }
  .cand-tag.synced {
    background: var(--accent-tint);
    color: var(--accent);
  }

  .follow-btn {
    position: absolute;
    right: 12px;
    bottom: 12px;
    z-index: 4;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 14px;
    border: 1px solid var(--primary);
    border-radius: var(--radius-pill);
    background: var(--primary);
    color: var(--on-primary);
    font-family: var(--font);
    font-size: var(--fs-small);
    font-weight: 600;
    cursor: pointer;
    transition: opacity 140ms ease, transform 140ms ease;
  }
  .follow-btn:hover {
    opacity: 0.9;
  }

  /* Compact sizing inside medium, narrow, or short Now Playing windows (1000x680, 720x480). */
  @container (max-width: 840px) or (max-height: 620px) {
    .lyrics-wrap.stage {
      --lyric-size: clamp(24px, 3.2cqw, 34px);
    }
  }
  @container (max-width: 680px) or (max-height: 520px) {
    .lyrics-wrap.stage {
      --lyric-size: clamp(20px, 4.2cqw, 25px);
    }
    .dot {
      width: 10px;
      height: 10px;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .line,
    .follow-btn,
    .aa-btn {
      transition: none;
    }
    .line {
      transform: none;
      filter: none !important;
    }
    .word {
      transform: none;
      filter: none !important;
    }
  }
</style>
