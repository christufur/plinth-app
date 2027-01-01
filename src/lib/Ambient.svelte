<script lang="ts">
  import { arrive, linger } from "$lib/motion";
  import { player } from "$lib/player.svelte";
  import { activeTheme, theme } from "$lib/theme.svelte";
  import { blur, cloud, coverColours, mix, parseCssColor, SATURATE, saturate, scrimStrength, tone, type Rgb } from "$lib/ambient";

  // `bass` (0..1) swells the areas a little; the caller smooths it
  let { src, enabled, bass = 0 }: { src: string | null; enabled: boolean; bass?: number } = $props();

  // the picture is this small and soft, so scaling it up costs nothing and needs no CSS blur
  const SIZE = 64;

  type Art = { url: string; base: string; areas: string[]; scrim: number };

  let shown = $derived(enabled ? src : null);
  let art: Art | null = $state.raw(null);
  let root: HTMLElement | null = $state(null);

  let visible = $state(typeof document === "undefined" || document.visibilityState === "visible");
  const moving = $derived(player.state === "playing" && visible);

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

  function readInk(el: HTMLElement): { inks: Rgb[]; ground: Rgb } {
    const ground = resolveToken(el, "--ground") ?? (theme.resolved === "light" ? [255, 255, 255] : [18, 18, 18]);
    const inks: Rgb[] = [];
    for (const n of ["--text", "--muted", "--faint"] as const) {
      const c = resolveToken(el, n);
      if (c) inks.push(c);
    }
    return { inks, ground: ground as Rgb };
  }

  function dataUrl(px: Uint8ClampedArray<ArrayBuffer>) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    canvas.getContext("2d")!.putImageData(new ImageData(px, SIZE, SIZE), 0, 0);
    return canvas.toDataURL();
  }

  // the whole field, drawn once per song
  function paint(img: HTMLImageElement, inks: Rgb[], ground: Rgb): Art {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, SIZE, SIZE);
    const px = ctx.getImageData(0, 0, SIZE, SIZE).data;
    const samples: Rgb[] = [];
    for (let i = 0; i < px.length; i += 16) samples.push(saturate([px[i], px[i + 1], px[i + 2]]));
    // the areas stand out from a base that sits nearer to the ground
    const colours = coverColours(samples).map((c, i) => mix(tone(c, inks, ground), ground, i * 0.16));
    // a grey cover has only light and dark to move with, so its base sits further back
    const behind = Math.max(...colours[0]) - Math.min(...colours[0]) < 20 ? 0.72 : 0.48;
    blur(px, SIZE, 7);
    const shades: Rgb[] = [];
    for (let i = 0; i < px.length; i += 4) {
      const c = mix(tone(saturate([px[i], px[i + 1], px[i + 2]]), inks, ground), ground, behind);
      px.set(c, i);
      px[i + 3] = 255;
      if (i % 64 === 0) shades.push(c);
    }
    // where two areas cross, their mix can be darker than both
    const crossed = colours.map((c, i) => mix(c, colours[(i + 1) % 3], 0.5));
    return {
      url: img.src,
      base: dataUrl(px),
      areas: colours.map((c, i) => dataUrl(cloud(c, SIZE, i * 2.1 + 0.4))),
      // the floor covers what scaling and blending round away
      scrim: Math.max(0.04, scrimStrength([...colours, ...crossed, ...shades], inks, ground)),
    };
  }

  $effect(() => {
    const url = shown;
    const el = root;
    // the inks are read from the page, so a change of theme or mode paints again
    void [theme.resolved, activeTheme()];
    if (!url) art = null;
    if (!url || !el) return;
    let stale = false;
    const img = new Image();
    // nothing readable to draw from (tainted or broken picture): plain ground
    const none = () => ({ url, base: "", areas: [], scrim: 1 });
    img.onload = () => {
      if (stale) return;
      const { inks, ground } = readInk(el);
      try {
        art = inks.length ? paint(img, inks, ground) : none();
      } catch {
        art = none();
      }
    };
    img.onerror = () => {
      if (!stale) art = none();
    };
    img.src = url;
    return () => {
      stale = true;
    };
  });
</script>

{#if shown}
  <div class="ambient" class:moving bind:this={root} aria-hidden="true" style:--bass={bass}>
    {#each art ? [art] : [] as a (a.url)}
      <div class="set" in:arrive={{ duration: 600 }} out:linger={{ duration: 600 }}>
        {#if a.base}
          <img class="base" src={a.base} alt="" />
          <div class="areas">
            {#each a.areas as area, i}
              <div class="path p{i}"><img class="area" src={area} alt="" /></div>
            {/each}
          </div>
        {/if}
        <div class="scrim" style:opacity={a.scrim}></div>
      </div>
    {/each}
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
  /* opaque, so new colours over old ones are a straight blend */
  .set,
  .areas,
  .scrim {
    position: absolute;
    inset: 0;
  }
  .set,
  .scrim {
    background: var(--ground);
  }
  .base {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .areas {
    transform: scale(calc(1 + clamp(0, var(--bass), 1) * 0.04));
  }
  /* each area drifts on its path and turns inside it, on times that do not line up */
  .path {
    position: absolute;
    aspect-ratio: 1;
    will-change: transform;
  }
  .area {
    display: block;
    width: 100%;
    height: 100%;
    /* full strength only on the beat; the colours were toned to be readable at 1 */
    opacity: calc(0.86 + clamp(0, var(--bass), 1) * 0.14);
    will-change: transform;
  }
  .p0 {
    width: 95%;
    left: -30%;
    top: -55%;
    animation: path0 19s ease-in-out -6s infinite alternate;
  }
  .p1 {
    width: 85%;
    right: -30%;
    top: -15%;
    animation: path1 23s ease-in-out -15s infinite alternate;
  }
  .p2 {
    width: 90%;
    left: 5%;
    bottom: -75%;
    animation: path2 31s ease-in-out -11s infinite alternate;
  }
  .p0 .area {
    animation: spin 37s linear infinite;
  }
  .p1 .area {
    animation: spin 29s linear -9s infinite reverse;
  }
  .p2 .area {
    animation: spin 40s linear -23s infinite;
  }
  /* paused, not removed, so the picture stays where it is when the music stops */
  .path,
  .area {
    animation-play-state: paused !important;
  }
  .moving .path,
  .moving .area {
    animation-play-state: running !important;
  }
  @keyframes path0 {
    from {
      transform: translate(-6%, 4%) scale(0.9);
    }
    to {
      transform: translate(42%, 30%) scale(1.12);
    }
  }
  @keyframes path1 {
    from {
      transform: translate(8%, -18%) scale(1.1);
    }
    to {
      transform: translate(-46%, 22%) scale(0.88);
    }
  }
  @keyframes path2 {
    from {
      transform: translate(-30%, 6%) scale(1);
    }
    to {
      transform: translate(34%, -34%) scale(1.18);
    }
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .path,
    .area {
      animation: none !important;
    }
    .areas {
      transform: none;
    }
    .area {
      opacity: 0.86;
    }
  }
</style>
