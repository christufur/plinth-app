<script lang="ts">
  import Volume2 from "@lucide/svelte/icons/volume-2";
  import Volume1 from "@lucide/svelte/icons/volume-1";
  import VolumeX from "@lucide/svelte/icons/volume-x";
  import { player, setVolume, toggleMute } from "$lib/player.svelte";

  let pct = $derived(Math.round(Math.min(1, Math.max(0, player.volume)) * 100));
</script>

<div class="vol">
  <button
    type="button"
    class="icon vol-btn"
    aria-label={player.volume ? "Mute" : "Unmute"}
    data-tip={player.volume ? "Mute (M)" : "Unmute (M)"}
    data-tip-end
    onclick={toggleMute}
  >
    {#if !player.volume}
      <VolumeX size={16} />
    {:else if player.volume < 0.5}
      <Volume1 size={16} />
    {:else}
      <Volume2 size={16} />
    {/if}
  </button>
  <!-- a range input draws no pseudo-elements, so the tip hangs on this wrapper -->
  <span class="slider" data-tip="Volume (Shift+↑/↓)" data-tip-end>
    <span class="vol-track" aria-hidden="true">
      <span class="vol-fill" style:width="{pct}%"></span>
      <span class="vol-thumb" style:left="{pct}%"></span>
    </span>
    <input
      type="range"
      aria-label="Volume"
      aria-valuetext="{pct}%"
      min="0"
      max="1"
      step="0.01"
      value={player.volume}
      oninput={(e) => setVolume(+e.currentTarget.value)}
    />
  </span>
</div>

<style>
  .vol {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--muted);
  }
  .vol-btn {
    width: 32px;
    height: 32px;
  }
  .slider {
    position: relative;
    display: flex;
    align-items: center;
    width: 84px;
    height: 20px;
  }
  .vol-track {
    position: relative;
    width: 100%;
    height: 4px;
    border-radius: var(--radius-pill);
    background: var(--raised);
    pointer-events: none;
  }
  .vol-fill {
    position: absolute;
    inset: 0 auto 0 0;
    border-radius: var(--radius-pill);
    /* volume is a setting, not playback data */
    background: var(--muted);
  }
  .slider:hover .vol-fill,
  .slider:focus-within .vol-fill {
    background: var(--text);
  }
  .vol-thumb {
    position: absolute;
    top: 50%;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--text);
    transform: translate(-50%, -50%) scale(0.85);
    opacity: 0;
    transition: transform 140ms ease, opacity 140ms ease;
  }
  .slider:hover .vol-thumb,
  .slider:focus-within .vol-thumb {
    opacity: 1;
    transform: translate(-50%, -50%) scale(1);
  }
  .slider input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }
  .slider:focus-within .vol-track {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
  }
  /* narrow windows in the player bar: drop the slider first while keeping mute and keyboard volume */
  @media (max-width: 900px) {
    :global(footer.player-bar) .slider {
      display: none;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .vol-thumb {
      transition: none;
    }
  }
</style>
