<script lang="ts">
  import { openUrl } from "@tauri-apps/plugin-opener";
  import ExternalLink from "@lucide/svelte/icons/external-link";
  import Dialog from "$lib/Dialog.svelte";
  import { errorMessage } from "$lib/settings";

  // `onimport` throws when the text is not a theme
  let { onimport, onclose }: { onimport: (text: string, fileName?: string) => void; onclose: () => void } = $props();

  const MAX_BYTES = 256 * 1024;
  let text = $state("");
  let error = $state<string | null>(null);

  function read(from: string, fileName?: string) {
    error = null;
    try {
      if (from.length > MAX_BYTES) throw new Error("Theme is too large (limit is 256 KB).");
      onimport(from, fileName);
    } catch (err) {
      error = errorMessage(err, "Could not import that theme.");
    }
  }

  async function onFile(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    if (file.size > MAX_BYTES) error = "Theme is too large (limit is 256 KB).";
    else read(await file.text(), file.name);
  }
</script>

<Dialog label="theme-import-title" width="34rem" changed={() => text.trim().length > 0} {onclose}>
  <form
    class="body"
    onsubmit={(e) => {
      e.preventDefault();
      read(text);
    }}
  >
    <h2 id="theme-import-title">Import a theme</h2>
    <p class="help">
      Paste a theme from Plinth, T3 Code or VS Code. Plinth takes its colours and makes the text easy to read.
    </p>
    <label class="field">
      <span class="label">Theme JSON</span>
      <textarea
        rows="9"
        spellcheck="false"
        bind:value={text}
        oninput={() => (error = null)}
        aria-invalid={error ? "true" : undefined}
        aria-describedby={error ? "theme-import-error" : undefined}
        {@attach (el: HTMLTextAreaElement) => el.focus()}
      ></textarea>
    </label>
    {#if error}
      <p id="theme-import-error" class="error" role="alert">{error}</p>
    {/if}
    <ul class="help">
      <li>
        T3 Code: copy a theme's JSON at
        <button type="button" class="link" onclick={() => openUrl("https://t3themes.com").catch(() => {})}>
          t3themes.com
          <ExternalLink size={12} aria-hidden="true" />
        </button>
      </li>
      <li>VS Code: run <strong>Developer: Generate Color Theme From Current Settings</strong> and copy the result.</li>
    </ul>
    <div class="actions">
      <label class="btn file">
        <input type="file" accept=".json,.jsonc,application/json" onchange={onFile} />
        <span>Choose a file</span>
      </label>
      <button type="button" class="btn" onclick={onclose}>Cancel</button>
      <button type="submit" class="btn primary" disabled={!text.trim()}>Import theme</button>
    </div>
  </form>
</Dialog>

<style>
  .body {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 20px 24px 0;
  }
  h2 {
    font-size: 18px;
    font-weight: 600;
  }
  .help,
  .error {
    margin: 0;
    font-size: var(--fs-small);
    color: var(--muted);
  }
  .error {
    color: var(--negative);
  }
  ul.help {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding-left: 18px;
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
  textarea {
    box-sizing: border-box;
    width: 100%;
    padding: 10px 12px;
    border: 1px solid var(--control);
    border-radius: var(--radius-control);
    background: var(--ground);
    color: var(--text);
    font: 12px/1.5 "JetBrains Mono", ui-monospace, monospace;
    resize: vertical;
  }
  .link {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 0;
    border: none;
    background: none;
    color: var(--accent);
    font: inherit;
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
  .file {
    position: relative;
    margin-right: auto;
  }
  .file input {
    position: absolute;
    inset: 0;
    opacity: 0;
    overflow: hidden;
  }
  .file:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
