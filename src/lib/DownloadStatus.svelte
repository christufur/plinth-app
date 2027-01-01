<script lang="ts">
  import { revealItemInDir } from "@tauri-apps/plugin-opener";
  import X from "@lucide/svelte/icons/x";
  import { dl } from "$lib/downloader.svelte";
</script>

{#if dl.running}
  <div class="status" role="status">
    {#if dl.pct !== null && dl.pct < 1}
      <progress aria-label="Downloading" value={dl.pct}></progress>
      <span>Downloading… <span class="pct">{Math.round(dl.pct * 100)}%</span></span>
    {:else}
      <progress aria-label="Working"></progress>
      <span>
        {dl.pct === null
          ? "Fetching video info… (the first download also installs yt-dlp and ffmpeg)"
          : "Converting to m4a…"}
      </span>
    {/if}
  </div>
{/if}
{#if dl.error}
  <div class="status error" role="alert">
    <span>{dl.error}</span>
    <button type="button" class="dismiss" onclick={() => (dl.error = null)} aria-label="Dismiss">
      <X size={14} aria-hidden="true" />
    </button>
  </div>
{/if}
{#if dl.saved}
  {@const path = dl.saved.path}
  <div class="status saved" role="status">
    <span>Saved to {dl.saved.name}</span>
    <button type="button" class="reveal" onclick={() => revealItemInDir(path)}>Show in Finder</button>
    <button type="button" class="dismiss" onclick={() => (dl.saved = null)} aria-label="Dismiss">
      <X size={14} aria-hidden="true" />
    </button>
  </div>
{/if}

<style>
  .status {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 14px;
    margin-bottom: 16px;
    border: 1px solid var(--rule);
    border-radius: var(--radius-row);
    background: var(--surface);
  }
  .status progress {
    flex: none;
    width: 8rem;
    accent-color: var(--accent);
  }
  .status > span {
    flex: 1;
    min-width: 0;
  }
  .pct {
    font-family: var(--font-num);
    font-variant-numeric: tabular-nums;
  }
  .status.error {
    color: var(--negative);
  }
  .status.saved {
    color: var(--muted);
  }
  .status.saved > span {
    color: var(--text);
  }
  .dismiss {
    display: grid;
    place-items: center;
    flex: none;
    width: 24px;
    height: 24px;
    padding: 0;
    border: none;
    border-radius: var(--radius-control);
    background: none;
    color: inherit;
    cursor: pointer;
  }
  .dismiss:hover {
    background: var(--raised);
  }
  .reveal {
    flex: none;
    padding: 0;
    border: none;
    background: none;
    white-space: nowrap;
    text-decoration: underline;
    color: var(--accent);
    cursor: pointer;
  }
</style>
