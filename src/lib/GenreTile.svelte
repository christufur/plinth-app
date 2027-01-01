<script module lang="ts">
  // Bounded cache of sampled genre tile washes by primary cover path so scrolling back never re-samples.
  const tileWashCache = new Map<string, string>();
</script>

<script lang="ts">
  import Play from "@lucide/svelte/icons/play";
  import { coverOf, fetchedArt } from "$lib/library.svelte";
  import { computeCoverWash } from "$lib/coverWash";
  import Cover from "$lib/Cover.svelte";

  let {
    name,
    subtitle,
    covers,
    onopen,
    onplay,
    onkey,
  }: {
    name: string;
    subtitle: string;
    covers: string[];
    onopen: () => void;
    onplay: () => void;
    onkey: (e: KeyboardEvent) => void;
  } = $props();

  let probeEl = $state<HTMLElement | null>(null);
  let primaryCover = $derived(covers[0] ?? null);
  let fetched = $derived(primaryCover ? (fetchedArt.byPath[primaryCover] ?? null) : null);
  let wash = $state<string | null>(null);

  $effect(() => {
    const path = primaryCover;
    const onlineSrc = fetched;
    const el = probeEl;
    if (!path || !el) {
      wash = null;
      return;
    }
    const cached = !onlineSrc ? tileWashCache.get(path) : undefined;
    if (cached) {
      wash = cached;
      return;
    }

    let active = true;
    (async () => {
      const src = onlineSrc ?? (await coverOf(path, 96));
      if (!active || !src) {
        if (active) wash = null;
        return;
      }
      const next = await computeCoverWash(src, el, false);
      if (active && next) {
        wash = next;
        if (tileWashCache.size >= 120) {
          const oldest = tileWashCache.keys().next().value;
          if (oldest !== undefined) tileWashCache.delete(oldest);
        }
        tileWashCache.set(path, next);
      }
    })();

    return () => {
      active = false;
    };
  });
</script>

<div class="genre-tile" style:--tile-wash={wash ?? undefined}>
  <!-- dark-ground token scope so computeCoverWash always yields a colour readable under white text -->
  <span class="wash-probe" aria-hidden="true" bind:this={probeEl}></span>

  {#if covers.length}
    <div class="fan" aria-hidden="true">
      {#each covers.slice(0, 3) as path, idx (`${idx}:${path}`)}
        <div class="sleeve s{idx}">
          <Cover {path} fill iconSize={20} />
        </div>
      {/each}
    </div>
  {/if}

  <div class="scrim" aria-hidden="true"></div>

  <button
    type="button"
    class="tile-open"
    aria-label={`${name}, ${subtitle}`}
    onclick={onopen}
    onkeydown={onkey}
  >
    <span class="genre-name">{name}</span>
    <span class="genre-count">{subtitle}</span>
  </button>

  <button
    type="button"
    class="tile-play"
    aria-label={`Play ${name}`}
    onclick={onplay}
    onkeydown={onkey}
  >
    <Play size={15} fill="currentColor" aria-hidden="true" />
  </button>
</div>

<style>
  .genre-tile {
    position: relative;
    height: 120px;
    border-radius: calc(var(--radius-row) * 1.125);
    overflow: hidden;
    /* deep neutral fallback before cover art samples; white text on top stays >= 4.5:1 in every theme */
    background: var(--tile-wash, rgb(36 38 44));
    border: 1px solid color-mix(in srgb, var(--rule) 65%, transparent);
    box-sizing: border-box;
  }
  .wash-probe {
    position: absolute;
    width: 0;
    height: 0;
    pointer-events: none;
    visibility: hidden;
    --ground: rgb(28 30 36);
    --text: rgb(255 255 255);
    --muted: rgb(228 228 232);
    --accent: rgb(255 255 255);
  }
  .fan {
    position: absolute;
    right: 12px;
    top: 50%;
    z-index: 1;
    display: flex;
    flex-direction: row-reverse;
    align-items: center;
    transform: translateY(-50%);
    pointer-events: none;
  }
  .sleeve {
    position: relative;
    width: 76px;
    height: 76px;
    flex: none;
    border-radius: var(--radius-small);
    overflow: hidden;
    box-shadow: 0 4px 12px rgb(0 0 0 / 0.35);
    transition: transform 150ms ease-out;
  }
  .sleeve.s0 {
    z-index: 3;
    transform: rotate(4deg);
  }
  .sleeve.s1 {
    z-index: 2;
    margin-right: -30px;
    transform: translateY(4px) rotate(-3deg);
  }
  .sleeve.s2 {
    z-index: 1;
    margin-right: -30px;
    transform: translateY(8px) rotate(-9deg);
  }
  .genre-tile:hover .sleeve.s0 {
    transform: translateY(-2px) rotate(6deg);
  }
  .genre-tile:hover .sleeve.s1 {
    transform: translateY(1px) rotate(-4deg);
  }
  .genre-tile:hover .sleeve.s2 {
    transform: translateY(5px) rotate(-11deg);
  }
  .scrim {
    position: absolute;
    inset: 0;
    z-index: 2;
    pointer-events: none;
    background: linear-gradient(
      90deg,
      rgb(0 0 0 / 0.66) 0%,
      rgb(0 0 0 / 0.5) 48%,
      rgb(0 0 0 / 0.14) 84%,
      rgb(0 0 0 / 0.08) 100%
    );
  }
  .tile-open {
    all: unset;
    position: relative;
    z-index: 3;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    align-items: flex-start;
    gap: 4px;
    width: 100%;
    height: 100%;
    padding: 16px;
    cursor: pointer;
    border-radius: calc(var(--radius-row) * 1.125);
  }
  .tile-open:focus-visible {
    outline: none;
  }
  .genre-name {
    max-width: 60%;
    font-size: 18px;
    font-weight: var(--display-weight, 700);
    letter-spacing: var(--display-tracking, -0.015em);
    line-height: 1.2;
    color: rgb(255 255 255);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .genre-count {
    max-width: 60%;
    font-family: var(--font);
    font-variant-numeric: tabular-nums;
    font-weight: 400;
    font-size: 12px;
    line-height: 1.3;
    color: rgb(255 255 255 / 0.88);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tile-play {
    position: absolute;
    right: 12px;
    bottom: 12px;
    z-index: 4;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    padding: 0;
    border: none;
    border-radius: var(--radius-pill);
    background: var(--primary);
    color: var(--on-primary);
    box-shadow: 0 2px 8px rgb(0 0 0 / 0.35);
    cursor: pointer;
    opacity: 0;
    transform: translateY(4px);
    transition: opacity 150ms ease-out, transform 150ms ease-out;
  }
  .tile-play :global(svg) {
    transform: translateX(1px);
  }
  .genre-tile:hover .tile-play,
  .genre-tile:focus-within .tile-play {
    opacity: 1;
    transform: translateY(0);
  }
  .tile-play:hover {
    opacity: 0.92;
  }
  .tile-play:active {
    transform: scale(0.97);
  }
  .tile-play:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  @media (hover: none) {
    .tile-play {
      opacity: 1;
      transform: none;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .sleeve,
    .tile-play {
      transition: none;
    }
    .genre-tile:hover .sleeve.s0 {
      transform: rotate(4deg);
    }
    .genre-tile:hover .sleeve.s1 {
      transform: translateY(4px) rotate(-3deg);
    }
    .genre-tile:hover .sleeve.s2 {
      transform: translateY(8px) rotate(-9deg);
    }
    .tile-play,
    .tile-play:active {
      transform: none;
    }
  }
</style>
