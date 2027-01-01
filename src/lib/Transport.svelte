<script lang="ts">
  import SkipBack from "@lucide/svelte/icons/skip-back";
  import SkipForward from "@lucide/svelte/icons/skip-forward";
  import Play from "@lucide/svelte/icons/play";
  import Pause from "@lucide/svelte/icons/pause";
  import Shuffle from "@lucide/svelte/icons/shuffle";
  import Repeat from "@lucide/svelte/icons/repeat";
  import Repeat1 from "@lucide/svelte/icons/repeat-1";
  import { player, toggle, next, prev, canPrev, canNext, toggleShuffle, cycleRepeat } from "$lib/player.svelte";

  // compact: the Now Playing bar's form; the player bar sizes the buttons itself
  let { compact = false }: { compact?: boolean } = $props();
</script>

<div class="controls" class:compact>
  <button
    type="button"
    class="icon end"
    class:on={player.shuffle}
    aria-pressed={player.shuffle}
    aria-label="Shuffle"
    data-tip="Shuffle {player.shuffle ? 'on' : 'off'} (S)"
    onclick={toggleShuffle}
  >
    <Shuffle size={15} />
  </button>
  <button
    type="button"
    class="icon step"
    aria-label="Previous"
    data-tip="Previous (P)"
    onclick={prev}
    disabled={!canPrev()}
  >
    <SkipBack size={17} fill="currentColor" />
  </button>
  <button
    type="button"
    class="play"
    aria-label={player.state === "playing" ? "Pause" : "Play"}
    data-tip={player.state === "playing" ? "Pause (Space)" : "Play (Space)"}
    onclick={toggle}
    disabled={!player.track}
  >
    {#key player.state === "playing"}
      <span class="swap">
        {#if player.state === "playing"}
          <Pause size={16} fill="currentColor" />
        {:else}
          <Play size={16} fill="currentColor" class="play-glyph" />
        {/if}
      </span>
    {/key}
  </button>
  <button
    type="button"
    class="icon step"
    aria-label="Next"
    data-tip="Next (N)"
    onclick={() => next()}
    disabled={!canNext()}
  >
    <SkipForward size={17} fill="currentColor" />
  </button>
  <button
    type="button"
    class="icon end"
    class:on={player.repeat !== "off"}
    aria-label="Repeat: {player.repeat}"
    data-tip="Repeat: {player.repeat} (R)"
    onclick={cycleRepeat}
  >
    {#if player.repeat === "one"}
      <Repeat1 size={15} />
    {:else}
      <Repeat size={15} />
    {/if}
  </button>
</div>

<style>
  .controls {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
  }
  .controls .icon {
    width: 32px;
    height: 32px;
  }
  .controls .end {
    position: relative;
  }
  .controls .end.on::after {
    content: "";
    position: absolute;
    bottom: 1px;
    left: calc(50% - 1.5px);
    width: 3px;
    height: 3px;
    border-radius: 50%;
    /* on means more than colour, so it reads without colour too */
    background: currentColor;
  }
  .play {
    display: grid;
    place-items: center;
    flex: none;
    width: 38px;
    height: 38px;
    margin: 0 2px;
    padding: 0;
    border: none;
    border-radius: var(--radius-pill);
    background: var(--primary);
    color: var(--on-primary);
    cursor: pointer;
    transition: transform 140ms ease, opacity 140ms ease;
  }
  .swap {
    display: grid;
  }
  @media (prefers-reduced-motion: no-preference) {
    .swap {
      animation: swap 140ms ease-out;
    }
    @keyframes swap {
      from {
        opacity: 0;
        transform: scale(0.6);
      }
    }
  }
  .play :global(.play-glyph) {
    /* optical nudge for the right-pointing triangle */
    transform: translateX(1px);
  }
  .play:hover:not(:disabled) {
    transform: scale(1.05);
  }
  .play:active:not(:disabled),
  .controls .icon:active:not(:disabled) {
    transform: scale(0.97);
  }
  /* with no song the circle sits back instead of being the brightest thing on the bar */
  .play:disabled {
    background: var(--raised);
    color: var(--faint);
    cursor: default;
  }
  @media (max-width: 780px) {
    .controls {
      gap: 2px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .play {
      transition: none;
    }
  }
</style>
