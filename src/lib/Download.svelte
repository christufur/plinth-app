<script lang="ts">
  import { dl, download } from "$lib/downloader.svelte";
  import Dialog from "$lib/Dialog.svelte";

  let { onclose }: { onclose: () => void } = $props();

  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (dl.running || !dl.url.trim()) return;
    onclose();
    download();
  }
</script>

<Dialog label="dl-title" width="28rem" {onclose}>
  <form class="dl-form" onsubmit={submit}>
    <h2 id="dl-title">Add from a link</h2>
    <p class="dl-note">
      {dl.running ? "A download is running. Wait for it to finish." : "Paste a video link. Plinth saves its audio into your music folder."}
    </p>
    <label class="field">
      <span class="label">Video link</span>
      <input
        id="yt-url"
        type="url"
        placeholder="https://"
        bind:value={dl.url}
        disabled={dl.running}
        {@attach (el: HTMLInputElement) => {
          el.focus();
          el.select();
        }}
      />
    </label>
    <div class="actions">
      <button type="button" class="btn" onclick={onclose}>Cancel</button>
      <button type="submit" class="btn primary" disabled={dl.running || !dl.url.trim()}>Add song</button>
    </div>
  </form>
</Dialog>

<style>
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
