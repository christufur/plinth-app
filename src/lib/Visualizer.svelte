<!-- Layered waves in the cover's colours that rise with the music. Mounted means on: it asks Rust for the sound
     while the window is visible and gives it back when hidden or removed. Imports no player: the mini player uses it. -->
<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { listen } from "@tauri-apps/api/event";
  import X from "@lucide/svelte/icons/x";
  import { luminance, parseCssColor, type Rgb } from "$lib/ambient";
  import { calm } from "$lib/motion";
  import { BINS, band, bass, follow, pickColours, type VisualizerStatus } from "$lib/visualizer";

  let { cover = null, playing = false, height = "100%" }: { cover?: string | null; playing?: boolean; height?: string } = $props();

  const UNSUPPORTED_SEEN = "visualizerUnsupportedSeen";
  // low tones wide and slow, high tones fine; drawn back to front. `ink` picks the cover colour
  const LAYERS = [
    { from: 0, to: 6, ink: 0, waves: 0.8, speed: 0.5, rise: 0.52, swing: 0.19, fill: 0.7, line: 0.5, width: 1.5, offset: 0.4 },
    { from: 3, to: 11, ink: 0, waves: 1.15, speed: -0.65, rise: 0.38, swing: 0.15, fill: 0.5, line: 0.7, width: 1.5, offset: 3.4 },
    { from: 9, to: 22, ink: 1, waves: 1.75, speed: 0.95, rise: 0.36, swing: 0.13, fill: 0.46, line: 0.85, width: 1.5, offset: 2.1 },
    { from: 14, to: 24, ink: 1, waves: 2.3, speed: -1.15, rise: 0.22, swing: 0.1, fill: 0, line: 0.35, width: 1, offset: 5.3 },
    { from: 22, to: 32, ink: 2, waves: 3.6, speed: 1.8, rise: 0.22, swing: 0.07, fill: 0.16, line: 0.9, width: 1.25, offset: 4.4 },
  ];

  let canvas: HTMLCanvasElement;
  let status = $state<VisualizerStatus>("idle");
  let dismissed = $state(false);
  let seen = localStorage.getItem(UNSUPPORTED_SEEN) === "yes";
  const note = $derived(
    dismissed
      ? null
      : status === "no-sound"
        ? "No sound from Music. Allow Plinth under System Settings, Privacy & Security, Screen & System Audio Recording."
        : status === "unsupported" && !seen
          ? "This Mac cannot read the Music app's sound."
          : null,
  );
  const dismiss = () => {
    dismissed = true;
    if (status === "unsupported") localStorage.setItem(UNSUPPORTED_SEEN, "yes");
  };

  let samples: Rgb[] = [];
  let redraw = () => {};
  let recolour = () => {};
  let wake = () => {};

  onMount(() => {
    const ctx = canvas.getContext("2d")!;
    const still = calm();
    const shown = new Float32Array(BINS);
    const silence = new Float32Array(BINS);
    const drift = new Float32Array(BINS);
    let target: ArrayLike<number> = silence;
    let heard = -1e9;
    let frame = 0;
    let last = 0;
    let phase = 0;
    let colours: Rgb[] = pickColours([]);
    let goal = colours;
    let light = false;
    let w = 0;
    let h = 0;
    let visible = document.visibilityState === "visible";
    let asked = false;
    let gone = false;

    // the Music app gives no sound: a slow swell that stays the same whatever plays
    const fallback = () => playing && (status === "no-sound" || status === "unsupported");

    function draw() {
      ctx.clearRect(0, 0, w, h);
      if (!w || !h) return;
      const tall = h >= 181;
      const base = h * (tall ? 0.69 : 0.84) - bass(shown) * h * 0.03;
      // short strips need more of their height to show any movement
      const gain = tall ? 1 : 1.3;
      const step = Math.max(3, w / 130);
      ctx.lineJoin = "round";
      LAYERS.forEach((layer, index) => {
        const [r, g, b] = colours[layer.ink].map(Math.round);
        const ink = (alpha: number) => `rgba(${r},${g},${b},${alpha})`;
        // quiet passages still move, so lift the low end of the range
        const energy = still ? 0.4 : Math.min(1, band(shown, layer.from, layer.to) * 1.5) ** 1.25;
        const count = layer.to - layer.from;
        const points: [number, number][] = [];
        let top = base;
        for (let x = 0; ; x += step) {
          const u = Math.min(1, x / w);
          // the layer's own bins, laid across the width and eased, give each song its own shape
          const at = u * (count - 1);
          const i = Math.floor(at);
          const t = (1 - Math.cos((at - i) * Math.PI)) / 2;
          const a = still ? 0.4 : shown[layer.from + i];
          const local = a + ((still ? 0.4 : shown[layer.from + Math.min(count - 1, i + 1)]) - a) * t;
          const turn = u * layer.waves * Math.PI * 2 + layer.offset;
          const wave = (Math.sin(turn + phase * layer.speed) + 0.45 * Math.sin(turn * 1.63 - phase * layer.speed * 0.7 + index)) / 1.45;
          // one slow hump across the width, so the edges stay quieter than the middle
          const hump = 0.55 + 0.45 * Math.sin(Math.PI * u);
          const y = base - h * gain * hump * (energy * layer.rise * (0.6 + 0.4 * local) + local * 0.05 + wave * layer.swing * (energy * 0.75 + local * 0.35));
          points.push([u * w, y]);
          if (y < top) top = y;
          if (u === 1) break;
        }
        const trace = () => {
          ctx.beginPath();
          ctx.moveTo(points[0][0], points[0][1]);
          for (let p = 1; p < points.length - 1; p++) {
            ctx.quadraticCurveTo(points[p][0], points[p][1], (points[p][0] + points[p + 1][0]) / 2, (points[p][1] + points[p + 1][1]) / 2);
          }
          ctx.lineTo(w, points[points.length - 1][1]);
        };
        // the body of a wave swells with it and is gone on a calm line
        const body = layer.fill * Math.min(1, energy * 3);
        if (body > 0.01) {
          const fill = ctx.createLinearGradient(0, top, 0, Math.min(h, base + h * 0.22));
          fill.addColorStop(0, ink(body));
          fill.addColorStop(0.5, ink(body * 0.4));
          fill.addColorStop(1, ink(0));
          trace();
          ctx.lineTo(w, h);
          ctx.lineTo(0, h);
          ctx.fillStyle = fill;
          ctx.fill();
        }
        const edge = ctx.createLinearGradient(0, 0, w, 0);
        edge.addColorStop(0, ink(0));
        edge.addColorStop(0.18, ink(layer.line));
        edge.addColorStop(0.82, ink(layer.line));
        edge.addColorStop(1, ink(0));
        trace();
        ctx.strokeStyle = edge;
        ctx.lineWidth = layer.width;
        ctx.stroke();
      });
    }

    function tick(now: number) {
      frame = 0;
      const dt = last ? Math.min(64, now - last) : 16;
      last = now;
      const slow = fallback();
      if (slow) for (let i = 0; i < BINS; i++) drift[i] = 58 + 26 * Math.sin(now / 2300 + i * 0.23);
      // a spectrum that stops coming counts as silence
      const level = follow(shown, slow ? drift : playing && now - heard < 400 ? target : silence, dt);
      phase += (dt / 1000) * (slow ? 0.35 : 0.8 + bass(shown) * 1.6);
      const ease = 1 - Math.exp(-dt / 220);
      colours = colours.map((c, i) => c.map((v, j) => v + (goal[i][j] - v) * ease) as Rgb);
      if (!slow && level < 0.004 && !(playing && now - heard < 400)) {
        // settled: one last calm line, then no more frames
        shown.fill(0);
        colours = goal;
        last = 0;
        draw();
        return;
      }
      draw();
      frame = requestAnimationFrame(tick);
    }

    wake = () => {
      if (!frame && visible && !still && !gone) frame = requestAnimationFrame(tick);
    };
    const halt = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      last = 0;
    };
    redraw = () => {
      if (!frame) draw();
    };
    recolour = () => {
      // the text colour says which ground the canvas lies on
      light = luminance(parseCssColor(getComputedStyle(canvas).color) ?? [255, 255, 255]) < 0.4;
      goal = pickColours(samples, light);
      if (!frame) colours = goal;
      redraw();
    };

    const resize = new ResizeObserver(() => {
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      draw();
    });
    resize.observe(canvas);

    // reduced motion shows a still shape, so it needs no sound
    const ask = (on: boolean) => {
      if (on === asked || (on && still)) return;
      asked = on;
      invoke<VisualizerStatus>("set_visualizer", { on })
        .then((answer) => {
          if (!gone && on && asked && answer) {
            status = answer;
            wake();
          }
        })
        .catch(() => {});
    };
    const listeners = Promise.all([
      listen<number[]>("spectrum", (e) => {
        if (!visible || still) return;
        target = e.payload;
        heard = performance.now();
        // zeros after the line has settled need no frame
        if (e.payload.some((v) => v > 0)) wake();
      }),
      listen<VisualizerStatus>("visualizer_status", (e) => {
        status = e.payload;
        wake();
      }),
    ]);
    // listen first: the first events can follow the command at once
    listeners.then(() => !gone && ask(visible));
    const onVisibility = () => {
      visible = document.visibilityState === "visible";
      ask(visible);
      if (visible) wake();
      else halt();
    };
    const onHide = () => ask(false);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onHide);

    return () => {
      gone = true;
      halt();
      ask(false);
      resize.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onHide);
      void listeners.then((fns) => fns.forEach((off) => off()));
    };
  });

  $effect(() => {
    const url = cover;
    const apply = (next: Rgb[]) => {
      samples = next;
      untrack(recolour);
    };
    if (!url) return apply([]);
    const img = new Image();
    img.onload = () => {
      try {
        const small = document.createElement("canvas");
        small.width = small.height = 12;
        const ctx = small.getContext("2d", { willReadFrequently: true })!;
        ctx.drawImage(img, 0, 0, 12, 12);
        const data = ctx.getImageData(0, 0, 12, 12).data;
        apply(Array.from({ length: 144 }, (_, i): Rgb => [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]]));
      } catch {
        apply([]);
      }
    };
    img.onerror = () => apply([]);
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

<div class="visualizer" style:height>
  <canvas bind:this={canvas} aria-hidden="true"></canvas>
  {#if note}
    <div class="note" role="status">
      <p>{note}</p>
      <button type="button" class="icon" aria-label="Close message" onclick={dismiss}><X size={14} /></button>
    </div>
  {/if}
</div>

<style>
  .visualizer {
    position: relative;
    width: 100%;
    /* the canvas takes no pointer, so drags reach what is under it */
    pointer-events: none;
  }
  canvas {
    display: block;
    width: 100%;
    height: 100%;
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
