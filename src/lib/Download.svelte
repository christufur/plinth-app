<script lang="ts">
  import { dl, download } from "$lib/downloader.svelte";
  import Dialog from "$lib/Dialog.svelte";

  let open = $state(false);

  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (dl.running || !dl.url.trim()) return;
    open = false;
    download();
  }
</script>

<button
  type="button"
  class="url-trigger"
  onclick={() => (open = true)}
  aria-haspopup="dialog"
  aria-busy={dl.running || undefined}
  data-tip="Download audio from a video link"
  data-tip-below
>
  <span class="yt-dot" aria-hidden="true"></span>
  <span>{dl.running ? "Adding…" : "Add from URL"}</span>
</button>

{#if open}
  <Dialog label="dl-title" width="28rem" onclose={() => (open = false)}>
    <form class="dl-form" onsubmit={submit}>
      <h2 id="dl-title">Add from URL</h2>
      <p class="dl-note">Paste a video link to strip its audio into your music folder.</p>
      <label class="field">
        <span class="label">Video URL</span>
        <input
          id="yt-url"
          type="url"
          placeholder="Paste a video link"
          aria-label="YouTube URL to strip audio from"
          bind:value={dl.url}
          disabled={dl.running}
          {@attach (el: HTMLInputElement) => {
            el.focus();
            el.select();
          }}
        />
      </label>
      <div class="actions">
        <button type="button" class="btn" onclick={() => (open = false)}>Cancel</button>
        <button type="submit" class="btn primary" disabled={dl.running || !dl.url.trim()}>Strip audio</button>
      </div>
    </form>
  </Dialog>
{/if}

<style>
  .url-trigger {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    flex: none;
    height: 34px;
    padding: 0 13px;
    border: 1px solid var(--rule);
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--muted);
    font-size: 12.5px;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
  }
  .url-trigger:hover {
    background: var(--surface);
    color: var(--text);
  }
  .yt-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--yt);
    flex: none;
  }
  .dl-form {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 20px 24px 0;
  }
  .dl-form h2 {
    font-size: 18px;
    font-weight: 600;
  }
  .dl-note {
    margin: 0;
    font-size: var(--fs-small);
    color: var(--muted);
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .label {
    font-size: var(--fs-small);
    font-weight: 500;
    color: var(--muted);
  }
  .field input {
    width: 100%;
    box-sizing: border-box;
    height: 36px;
    padding: 0 12px;
    border: 1px solid var(--control);
    border-radius: var(--radius-control);
    background: var(--ground);
    color: var(--text);
  }
  .field input::placeholder {
    color: var(--faint);
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
</style>
