<script lang="ts">
  import Cover from "$lib/Cover.svelte";

  let {
    paths,
    alt = "",
    eager = false,
    iconSize = 28,
  }: {
    paths: string[];
    alt?: string;
    eager?: boolean;
    iconSize?: number;
  } = $props();

  let quad = $derived(paths.length >= 4);
  let tileIcon = $derived(Math.max(12, Math.round(iconSize * 0.45)));
</script>

{#if quad}
  <div class="mosaic" role={alt ? "img" : undefined} aria-label={alt || undefined}>
    {#each paths.slice(0, 4) as p, idx (`${idx}:${p}`)}
      <div class="cell">
        <Cover path={p} fill {eager} iconSize={tileIcon} />
      </div>
    {/each}
  </div>
{:else}
  <Cover path={paths[0] ?? null} {alt} {eager} {iconSize} />
{/if}

<style>
  .mosaic {
    position: relative;
    display: grid;
    grid-template-columns: 1fr 1fr;
    grid-template-rows: 1fr 1fr;
    width: 100%;
    aspect-ratio: 1;
    overflow: hidden;
    border: 1px solid var(--rule);
    border-radius: var(--cover-radius, calc(var(--radius-row) * 1.125));
    background: var(--surface);
    box-sizing: border-box;
  }
  .cell {
    position: relative;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }
</style>
