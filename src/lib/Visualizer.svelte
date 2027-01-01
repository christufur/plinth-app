<!-- The cover as points of light that follow the music (dots.ts). Mounted means on: it asks Rust for the sound
     while the window is visible and gives it back when hidden or removed. Imports no player: the mini player uses it. -->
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
  import { BINS, Pulse, band, follow, type VisualizerStatus } from "$lib/visualizer";

  let {
    cover = null,
    playing = false,
    compact = false,
    problem = $bindable(null),
    onbeat,
  }: {
    cover?: string | null;
    playing?: boolean;
    /** The parent shows `problem` itself, where there is no room for the message. */
    compact?: boolean;
    problem?: "no-sound" | "unsupported" | null;
    /** The beat, 0..1, on every drawn frame; 0 once settled or removed. */
    onbeat?: (beat: number) => void;
  } = $props();

  const UNSUPPORTED_SEEN = "visualizerUnsupportedSeen";
  const BLEND_MS = 500;

  let canvas: HTMLCanvasElement;
  let status = $state<VisualizerStatus>("idle");
  let dismissed = $state(false);
  // no WebGL, or a lost context: the normal cover shows
  let failed = $state(false);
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

  onMount(() => {
    const still = calm();
    const shown = new Float32Array(BINS);
    const silence = new Float32Array(BINS);
    const pulse = new Pulse();
    let dots = createDots(canvas);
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
    let t = 0;
    let visible = document.visibilityState === "visible";
    let asked = false;
    let listening = false;
    let gone = false;

    const draw = () =>
      dots?.draw({
        t,
        mid: Math.min(1, band(shown, 9, 22) * 1.9),
        high: Math.min(1, band(shown, 22, BINS) * 2.4),
        blend,
        ring: pulse.ring,
      });

    function tick(now: number) {
      frame = 0;
      const dt = last ? Math.min(64, now - last) : 16;
      last = now;
      t += dt / 1000;
      // a spectrum that stops coming counts as silence
      const fresh = playing && now - heard < 400;
      const level = follow(shown, fresh ? target : silence, dt);
      const ringing = pulse.step(shown, dt);
      onbeat?.(pulse.ring[0]);
      blend = Math.min(1, blend + dt / BLEND_MS);
      if (!fresh && blend === 1 && level < 0.004 && ringing < 0.004) {
        // settled: one last calm picture, then no more frames
        shown.fill(0);
        pulse.reset();
        onbeat?.(0);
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
        // zeros count as silence, so the points settle and the frames stop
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
      onbeat?.(0);
      dots = null;
      failed = true;
      ask(false);
    };
    const onRestored = () => {
      dots = createDots(canvas);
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
      onbeat?.(0);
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
</script>

<div class="visualizer">
  <canvas bind:this={canvas} class:failed aria-hidden="true"></canvas>
  {#if failed && cover}<img src={cover} alt="" />{/if}
  {#if note}
    <div class="note" role="status">
      <p>{note}</p>
      <button type="button" class="icon" aria-label="Close message" onclick={() => (dismissed = true)}><X size={14} /></button>
    </div>
  {/if}
</div>

<style>
  .visualizer {
    position: relative;
    width: 100%;
    height: 100%;
    container-type: size;
    /* the canvas takes no pointer, so drags reach what is under it */
    pointer-events: none;
  }
  canvas,
  img {
    position: absolute;
    inset: 0;
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  canvas.failed {
    visibility: hidden;
  }
  .note {
    position: absolute;
    top: 34px;
    left: 12px;
    right: 12px;
    z-index: 2;
    display: flex;
    align-items: flex-start;
    gap: 6px;
    padding: 6px 6px 6px 10px;
    border-radius: var(--radius-row);
    background: var(--overlay);
    color: var(--muted);
    font-size: var(--fs-small);
    line-height: 1.4;
    pointer-events: auto;
  }
  /* a cover too small to carry the message stays clear */
  @container (max-height: 180px) {
    .note {
      display: none;
    }
  }
  .note p {
    flex: 1;
    margin: 0;
    align-self: center;
  }
  .note .icon {
    width: 24px;
    height: 24px;
  }
</style>
