<!-- Background wall of light dots that follow the music (dots.ts). Mounted means on: it asks Rust for
     the sound while the window is visible and gives it back when hidden or removed. Imports no player. -->
<script module lang="ts">
  // one request at a time: a slow "on" must not land after the "off" that followed it
  let asking: Promise<unknown> = Promise.resolve();
</script>

<script lang="ts">
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
  import X from "@lucide/svelte/icons/x";
  import { createDots, square } from "$lib/dots";
  import { calm } from "$lib/motion";
  import { BINS, band, follow, smooth, type VisualizerStatus } from "$lib/visualizer";

  let {
    cover = null,
    playing = false,
    mini = false,
    dimFrom = 1,
    compact = false,
    problem = $bindable(null),
    failed = $bindable(false),
  }: {
    cover?: string | null;
    playing?: boolean;
    mini?: boolean;
    /** Normalized X (0..1) where the dimmed text region begins; 0 dims all, 1 dims none. */
    dimFrom?: number;
    /** The parent shows `problem` itself, where there is no room for the message. */
    compact?: boolean;
    problem?: "no-sound" | "unsupported" | null;
    /** True when WebGL2 is unavailable or lost, so the parent can fall back. */
    failed?: boolean;
  } = $props();

  const UNSUPPORTED_SEEN = "visualizerUnsupportedSeen";
  const BLEND_MS = 500;

  let canvas: HTMLCanvasElement;
  let status = $state<VisualizerStatus>("idle");
  let dismissed = $state(false);
  const seen = localStorage.getItem(UNSUPPORTED_SEEN) === "yes";
  $effect(() => {
    problem = status === "no-sound" ? "no-sound" : status === "unsupported" && !seen ? "unsupported" : null;
    // said once, ever
    if (status === "unsupported") localStorage.setItem(UNSUPPORTED_SEEN, "yes");
  });
  const note = $derived(
    dismissed || compact || !problem
      ? null
      : problem === "no-sound"
        ? "No sound from Music. Allow Plinth under System Settings, Privacy & Security, Screen & System Audio Recording."
        : "This Mac cannot read the Music app's sound.",
  );

  let show = (_: HTMLImageElement | null) => {};
  let wake = () => {};
  let redraw = () => {};

  onMount(() => {
    const still = calm();
    const shown = new Float32Array(BINS);
    const smoothed = new Float32Array(BINS);
    const scratch = new Float32Array(BINS);
    const silence = new Float32Array(BINS);
    let dots = createDots(canvas, mini);
    failed = !dots;
    let before = square(null);
    let after = before;
    // 1 when the new picture has fully arrived; the first one has nothing to blend from
    let blend = 1;
    let first = true;
    let target: ArrayLike<number> = silence;
    let heard = -1e9;
    let frame = 0;
    let last = 0;
    let flow = 0;
    let bass = 0;
    let visible = document.visibilityState === "visible";
    let asked = false;
    let listening = false;
    let gone = false;

    const draw = () => {
      smooth(shown, smoothed, scratch);
      dots?.draw({ flow, bass, blend, dimFrom, band: smoothed });
    };

    function tick(now: number) {
      frame = 0;
      const dt = last ? Math.min(64, now - last) : 16;
      last = now;
      flow += dt / 1000;
      // a spectrum that stops coming counts as silence
      const fresh = playing && now - heard < 400;
      const level = follow(shown, fresh ? target : silence, dt);
      const bassGoal = fresh ? band(shown, 0, 4) : 0;
      bass += (bassGoal - bass) * (1 - Math.exp(-dt / (bassGoal > bass ? 30 : 200)));
      blend = Math.min(1, blend + dt / BLEND_MS);
      if (!fresh && blend === 1 && level < 0.004 && bass < 0.004) {
        // settled: one last calm picture, then no more frames
        shown.fill(0);
        bass = 0;
        last = 0;
        draw();
        return;
      }
      draw();
      frame = requestAnimationFrame(tick);
    }

    wake = () => {
      if (!frame && dots && visible && !still && !gone) frame = requestAnimationFrame(tick);
    };
    redraw = () => {
      if (!frame && dots && !gone) draw();
    };
    const halt = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      last = 0;
    };

    show = (img) => {
      before = first ? square(img) : after;
      after = first ? before : square(img);
      blend = first || still || !visible ? 1 : 0;
      // the placeholder before the first cover has loaded is not a picture to blend from
      first = first && !img;
      dots?.pictures(before, after);
      if (blend === 1 && !frame) draw();
      else wake();
    };

    const fit = () => {
      dots?.resize(canvas.clientWidth, canvas.clientHeight);
      if (!frame) draw();
    };
    const resize = new ResizeObserver(fit);
    resize.observe(canvas);
    dots?.pictures(before, after);
    fit();

    // reduced motion and no WebGL move nothing, so they need no sound
    const ask = (on: boolean) => {
      if (on === asked || (on && (still || !dots || !listening))) return;
      asked = on;
      asking = asking
        .then(() => invoke<VisualizerStatus>("set_visualizer", { on }))
        .then((answer) => {
          if (!gone && on && asked && answer) status = answer;
        })
        .catch(() => {});
    };
    // the plain listen also hears what Rust sends to the other window
    const here = getCurrentWebviewWindow();
    const listeners = Promise.all([
      here.listen<number[]>("spectrum", (e) => {
        if (!visible || still) return;
        target = e.payload;
        // zeros count as silence, so the levels settle and the frames stop
        if (!e.payload.some((v) => v > 0)) return;
        heard = performance.now();
        wake();
      }),
      here.listen<VisualizerStatus>("visualizer_status", (e) => {
        status = e.payload;
      }),
    ]);
    // listen first: the first events can follow the command at once
    listeners.then(() => {
      listening = true;
      if (!gone) ask(visible);
    });

    const onVisibility = () => {
      visible = document.visibilityState === "visible";
      ask(visible);
      if (visible) wake();
      else halt();
    };
    const onHide = () => ask(false);
    const onLost = (e: Event) => {
      // without this the context never comes back
      e.preventDefault();
      halt();
      dots = null;
      failed = true;
      ask(false);
    };
    const onRestored = () => {
      dots = createDots(canvas, mini);
      failed = !dots;
      dots?.pictures(before, after);
      fit();
      ask(visible);
      wake();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onHide);
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);

    return () => {
      gone = true;
      halt();
      failed = false;
      ask(false);
      resize.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onHide);
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      dots?.destroy();
      void listeners.then((fns) => fns.forEach((off) => off()));
    };
  });

  $effect(() => {
    const url = cover;
    if (!url) {
      // between two songs the cover is briefly unknown; holding the old one keeps the blend from old to new
      const wait = setTimeout(() => show(null), 600);
      return () => clearTimeout(wait);
    }
    const img = new Image();
    img.onload = () => show(img);
    img.onerror = () => show(null);
    img.src = url;
    return () => {
      img.onload = img.onerror = null;
    };
  });

  $effect(() => {
    playing;
    wake();
  });

  $effect(() => {
    dimFrom;
    redraw();
  });
</script>

<!-- sibling elements (no stacking-context wrapper), so the canvas sits behind content while the note sits above -->
<canvas bind:this={canvas} class="viz-canvas" class:failed aria-hidden="true"></canvas>
{#if note}
  <div class="viz-note" role="status">
    <p>{note}</p>
    <button type="button" class="icon" aria-label="Close message" onclick={() => (dismissed = true)}><X size={14} /></button>
  </div>
{/if}

<style>
  .viz-canvas {
    position: absolute;
    inset: 0;
    z-index: 0;
    display: block;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }
  .viz-canvas.failed {
    visibility: hidden;
  }
  .viz-note {
    position: absolute;
    top: var(--viz-note-top, 32px);
    left: 12px;
    right: 12px;
    z-index: 10;
    margin: 0 auto;
    max-width: 440px;
    display: flex;
    align-items: flex-start;
    gap: 6px;
    padding: 8px 8px 8px 12px;
    border: 1px solid var(--rule);
    border-radius: var(--radius-row);
    background: var(--overlay);
    color: var(--text);
    box-shadow: 0 8px 24px #0006;
    font-size: var(--fs-small);
    line-height: 1.4;
    pointer-events: auto;
  }
  .viz-note p {
    flex: 1;
    margin: 0;
    align-self: center;
  }
  .viz-note .icon {
    width: 24px;
    height: 24px;
    color: var(--muted);
  }
  .viz-note .icon:hover {
    color: var(--text);
  }
</style>
