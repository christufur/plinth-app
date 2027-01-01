<script lang="ts">
  import { player } from "$lib/player.svelte";
  import { theme } from "$lib/theme.svelte";
  import { parseCssColor, SATURATE, saturate, scrimStrength, tintForTheme, type Rgb } from "$lib/ambient";

  let { src, enabled }: { src: string | null; enabled: boolean } = $props();

  let shown = $state<string | null>(null);
  let prev = $state<string | null>(null);
  let fade = $state(false);
  let scrim = $state(0.72);
  let root: HTMLElement | null = $state(null);

  const light = $derived(theme.resolved === "light");
  let visible = $state(typeof document === "undefined" || document.visibilityState === "visible");
  const moving = $derived(enabled && !!src && player.state === "playing" && visible);

  $effect(() => {
    const onVis = () => {
      visible = document.visibilityState === "visible";
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  });

  function resolveToken(el: HTMLElement, name: string): Rgb | null {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    el.appendChild(probe);
    const c = parseCssColor(getComputedStyle(probe).color);
    probe.remove();
    return c;
  }

  function readInk(el: HTMLElement): { inks: Rgb[]; ground: Rgb } | null {
    const ground = resolveToken(el, "--ground") ?? (light ? [255, 255, 255] : [18, 18, 18]);
    const inks: Rgb[] = [];
    for (const n of ["--text", "--muted", "--faint"] as const) {
      const c = resolveToken(el, n);
      if (c) inks.push(c);
    }
    return inks.length ? { inks, ground: ground as Rgb } : null;
  }

  function sample(url: string, el: HTMLElement) {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 8;
        canvas.height = 8;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          scrim = 1;
          return;
        }
        ctx.drawImage(img, 0, 0, 8, 8);
        const data = ctx.getImageData(0, 0, 8, 8).data;
        const samples: Rgb[] = [];
        for (let i = 0; i < data.length; i += 4) samples.push(saturate([data[i], data[i + 1], data[i + 2]]));
        const ink = readInk(el);
        if (!ink) {
          scrim = 1;
          return;
        }
        scrim = scrimStrength(tintForTheme(samples, light), ink.inks, ink.ground);
      } catch {
        // tainted canvas or missing pixels: cover the field fully so text stays readable
        scrim = 1;
      }
    };
    img.onerror = () => {
      scrim = 1;
    };
    img.src = url;
  }

  $effect(() => {
    const next = enabled ? src : null;
    const el = root;
    const _mode = theme.resolved;
    if (next === shown) {
      if (next && el) sample(next, el);
      return;
    }
    prev = shown;
    shown = next;
    fade = true;
    const t = setTimeout(() => {
      fade = false;
      prev = null;
    }, 240);
    if (next && el) sample(next, el);
    else scrim = 0;
    return () => clearTimeout(t);
  });
</script>

{#if enabled && (shown || prev)}
  <div
    class="ambient"
    class:light
    class:moving
    bind:this={root}
    aria-hidden="true"
    style:--scrim={String(scrim)}
    style:--saturate={SATURATE}
  >
    {#if prev}
      <img class="layer out" class:fade src={prev} alt="" />
    {/if}
    {#if shown}
      <img class="layer in" class:fade src={shown} alt="" />
      <img class="layer turn" src={shown} alt="" />
    {/if}
    <div class="scrim"></div>
  </div>
{/if}

<style>
  .ambient {
    position: absolute;
    inset: 0;
    overflow: hidden;
    pointer-events: none;
    z-index: 0;
  }
  .layer {
    position: absolute;
    inset: -12%;
    width: 124%;
    height: 124%;
    object-fit: cover;
    filter: blur(var(--ambient-blur)) saturate(var(--saturate));
    /* keeps the blurred picture as one GPU layer, so moving it does not blur it again */
    will-change: transform;
    transform: scale(1.08);
    opacity: 1;
  }
  /* the same cover turned around and half clear: two slow layers never line up the same way twice */
  .layer.turn {
    transform: rotate(180deg) scale(1.5);
    opacity: 0.5;
  }
  .light .layer {
    opacity: 0.45;
  }
  .light .layer.turn {
    opacity: 0.25;
  }
  .moving .layer.turn {
    animation: turn 46s ease-in-out infinite alternate;
  }
  @keyframes turn {
    from {
      transform: rotate(180deg) scale(1.5) translate3d(-8%, 5%, 0);
    }
    to {
      transform: rotate(215deg) scale(1.7) translate3d(8%, -6%, 0);
    }
  }
  .layer.out.fade {
    opacity: 0;
    transition: opacity 220ms ease;
  }
  .layer.in.fade {
    animation: arrive 220ms ease;
  }
  @keyframes arrive {
    from {
      opacity: 0;
    }
  }
  .moving .layer.in {
    animation: drift 28s ease-in-out infinite alternate;
  }
  .moving .layer.in.fade {
    animation:
      arrive 220ms ease,
      drift 28s ease-in-out infinite alternate;
  }
  @keyframes drift {
    from {
      transform: scale(1.15) translate3d(-5%, -3%, 0);
    }
    to {
      transform: scale(1.35) translate3d(5%, 4%, 0);
    }
  }
  .scrim {
    position: absolute;
    inset: 0;
    background: var(--ground);
    opacity: var(--scrim, 0.72);
  }
  @media (prefers-reduced-motion: reduce) {
    .layer,
    .moving .layer.turn,
    .moving .layer.in,
    .moving .layer.in.fade,
    .layer.out.fade {
      animation: none;
      transition: none;
    }
  }
</style>
