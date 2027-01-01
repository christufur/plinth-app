<script lang="ts">
  import { onDestroy, onMount, untrack } from "svelte";
  import { getName, getVersion } from "@tauri-apps/api/app";
  import Palette from "@lucide/svelte/icons/palette";
  import Volume2 from "@lucide/svelte/icons/volume-2";
  import Folder from "@lucide/svelte/icons/folder";
  import Info from "@lucide/svelte/icons/info";
  import { library, pick, removeFolder } from "$lib/library.svelte";
  import { folderName, inFolder } from "$lib/folders";
  import { confirm } from "@tauri-apps/plugin-dialog";
  import { openUrl } from "@tauri-apps/plugin-opener";
  import { apple, refreshStatus, toggleApple } from "$lib/apple.svelte";
  import { online, toggleOnline } from "$lib/online.svelte";
  import { LISTENBRAINZ_SETTINGS_URL } from "$lib/listenbrainz";
  import {
    listenbrainz,
    refreshListenBrainz,
    connectListenBrainz,
    disconnectListenBrainz,
  } from "$lib/listenbrainz.svelte";
  import { theme, isBuiltin, applyTheme, install, previewTheme } from "$lib/theme.svelte";
  import {
    KEYBOARD_SHORTCUTS,
    SETTINGS_SECTIONS,
    themeStatus,
    type SettingsSection,
    recommendedPreamp,
  } from "$lib/settings";
  import { audio, refreshDevices, setCrossfade, setDevice, setEq, setReplaygain } from "$lib/audio.svelte";
  import { ambientEnabled, setAmbientEnabled } from "$lib/ambient";
  import { nowVisualizer, toggleNowVisualizer } from "$lib/nowVisualizer.svelte";
  import ThemeGallery from "$lib/ThemeGallery.svelte";
  import SoundSettings from "$lib/SoundSettings.svelte";

  let {
    section = "appearance",
    onimport,
  }: {
    section?: SettingsSection;
    onimport?: () => void;
  } = $props();

  let activeSection = $state<SettingsSection>(untrack(() => section));
  $effect(() => {
    activeSection = section;
  });

  let appName = $state("Plinth");
  let appVersion = $state<string | null>(null);
  let lbToken = $state("");

  const sectionIcons = {
    appearance: Palette,
    sound: Volume2,
    library: Folder,
    about: Info,
  } as const;

  onMount(async () => {
    void refreshStatus();
    void refreshListenBrainz();
    try {
      const name = await getName();
      if (typeof name === "string" && name.trim()) appName = name.trim();
    } catch {
      // keep default name when running outside the Tauri shell
    }
    try {
      const version = await getVersion();
      if (typeof version === "string" && version.trim()) appVersion = version.trim();
    } catch {
      // omit version when the Tauri app API is unavailable
    }
  });

  // Leaving Settings cancels any unsaved theme preview so the app returns cleanly.
  onDestroy(() => {
    if (theme.preview) previewTheme(null);
  });

  let movingColours = $state(ambientEnabled());
  function toggleMovingColours() {
    movingColours = !movingColours;
    setAmbientEnabled(movingColours);
  }

  async function handleLbConnect(e: SubmitEvent) {
    e.preventDefault();
    if (listenbrainz.connecting) return;
    const ok = await connectListenBrainz(lbToken);
    if (ok) lbToken = "";
  }

  async function handleLbDisconnect() {
    if (listenbrainz.disconnecting) return;
    await disconnectListenBrainz();
    lbToken = "";
  }

  async function openListenBrainzSettings() {
    try {
      await openUrl(LISTENBRAINZ_SETTINGS_URL);
    } catch {
      // ignore outside Tauri shell
    }
  }

  const songsIn = (folder: string) => library.tracks.filter((t) => inFolder(t.path, folder)).length;

  async function askRemove(folder: string) {
    const yes = await confirm(
      `Plinth deletes no file. The songs in ${folder} leave your library. Playlists, favorites and play history keep their entries.`,
      { title: `Remove ${folderName(folder)}?`, okLabel: "Remove" },
    );
    if (yes) removeFolder(folder);
  }

  function applyPreview() {
    const preview = theme.preview;
    if (!preview) return;
    if (!isBuiltin(preview.id)) {
      const status = themeStatus(preview, theme.installed, isBuiltin);
      if (!status.installed || status.updatable) install(preview);
    }
    applyTheme(preview.id);
  }

  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key !== "Escape" || !theme.preview) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("dialog")) return;
    if (target instanceof HTMLInputElement && target.type === "search" && target.value) return;
    e.preventDefault();
    previewTheme(null);
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

<div class="settings-shell">
  <div class="settings-layout">
    <nav class="settings-nav" aria-label="Settings sections">
      <h1 class="settings-title">Settings</h1>
      <div class="section-list">
        {#each SETTINGS_SECTIONS as item (item.id)}
          {@const Icon = sectionIcons[item.id]}
          <button
            type="button"
            class="s-tab"
            class:active={activeSection === item.id}
            aria-current={activeSection === item.id ? "page" : undefined}
            onclick={() => (activeSection = item.id)}
          >
            <Icon size={15} aria-hidden="true" />
            <span>{item.label}</span>
          </button>
        {/each}
      </div>
    </nav>

    <div class="settings-body">
      {#if theme.preview}
        <div class="preview-bar" role="status" aria-live="polite">
          <span class="preview-text">Previewing <strong>{theme.preview.name}</strong></span>
          <div class="preview-actions">
            <button type="button" class="btn sm primary" onclick={applyPreview}>Apply</button>
            <button type="button" class="btn sm" onclick={() => previewTheme(null)}>Cancel</button>
          </div>
        </div>
      {/if}

      {#if activeSection === "appearance"}
        <div class="plain-section">
          <div class="setting-row">
            <div class="row-info">
              <div class="row-label">Moving colours behind Now Playing</div>
              <p class="row-help">A slow colour field from the cover, only on the Now Playing page.</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={movingColours}
              aria-label="Moving colours behind Now Playing"
              class="switch"
              class:on={movingColours}
              onclick={toggleMovingColours}
            >
              <span class="thumb"></span>
            </button>
          </div>
          <div class="setting-row">
            <div class="row-info">
              <div class="row-label">Visualizer</div>
              <p class="row-help">
                Dots behind Now Playing and the mini player move with the music, in the colours of the cover. For Apple Music songs the Mac asks once for permission to read the Music app's sound. Nothing is recorded.
              </p>
            </div>
            <button type="button" role="switch" aria-checked={nowVisualizer.on} aria-label="Visualizer" class="switch" class:on={nowVisualizer.on} onclick={toggleNowVisualizer}>
              <span class="thumb"></span>
            </button>
          </div>
        </div>
        <ThemeGallery />
      {:else if activeSection === "sound"}
        <SoundSettings
          devices={audio.devices}
          deviceId={audio.device}
          eq={audio.eq}
          replaygain={audio.replaygain}
          crossfade={audio.crossfade}
          error={audio.error}
          onrefreshdevices={refreshDevices}
          ondevice={setDevice}
          oneq={(next) => setEq(next.gains && next.preamp === recommendedPreamp(next.gains) ? { ...next, autoPreamp: true } : next)}
          onreplaygain={setReplaygain}
          oncrossfade={setCrossfade}
          ondismisserror={() => (audio.error = null)}
        />
      {:else if activeSection === "library"}
        <div class="plain-section">
          <div class="setting-row">
            <div class="row-info">
              <div class="row-label">Music folders</div>
              <p class="row-help">
                {library.folders.length ? "" : "No music folder chosen yet. "}Plinth reads your folders and never moves your files.
              </p>
            </div>
            <button type="button" class="btn" onclick={pick}>Add folder…</button>
          </div>

          {#each library.folders as folder (folder)}
            {@const count = songsIn(folder)}
            <div class="setting-row">
              <div class="row-info">
                <div class="row-label">{folderName(folder)}</div>
                <p class="row-help">
                  <span class="mono-path">{folder}</span> ·
                  {library.missing.includes(folder) ? "Not found" : `${count} ${count === 1 ? "song" : "songs"}`}
                </p>
              </div>
              <button type="button" class="btn" aria-label="Remove {folderName(folder)}" onclick={() => askRemove(folder)}>
                Remove
              </button>
            </div>
          {/each}

          <div class="setting-row">
            <div class="row-info">
              <div class="row-label">Online lookups</div>
              <p class="row-help">
                Fetch missing album covers, lyrics, and community themes over the internet.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={online.enabled}
              aria-label="Online lookups"
              class="switch"
              class:on={online.enabled}
              onclick={toggleOnline}
            >
              <span class="thumb"></span>
            </button>
          </div>

          <div class="setting-row lb-row">
            <div class="row-info">
              <div class="row-label">ListenBrainz</div>
              <p class="row-help">
                Sends the songs you play to your ListenBrainz profile. Only title, artist, album, length and time are sent.
              </p>
            </div>

            {#if listenbrainz.connected && !listenbrainz.authFailed}
              <div class="lb-connected">
                <span class="lb-status">Connected as <strong>{listenbrainz.userName}</strong></span>
                <button
                  type="button"
                  class="btn"
                  disabled={listenbrainz.disconnecting}
                  onclick={handleLbDisconnect}
                >
                  Disconnect
                </button>
              </div>
              {#if !online.enabled}
                <p class="row-help lb-full">
                  Online lookups are off. Counted plays wait until you turn Online lookups back on.
                </p>
              {/if}
            {:else}
              <form class="lb-form" onsubmit={handleLbConnect}>
                <label class="lb-label" for="lb-token">User token</label>
                <div class="lb-input-row">
                  <input
                    id="lb-token"
                    type="password"
                    class="lb-input"
                    autocomplete="off"
                    spellcheck="false"
                    disabled={listenbrainz.connecting}
                    bind:value={lbToken}
                    oninput={() => {
                      if (listenbrainz.error) listenbrainz.error = null;
                    }}
                  />
                  <button
                    type="submit"
                    class="btn"
                    disabled={listenbrainz.connecting}
                  >
                    {listenbrainz.connecting ? "Connecting…" : "Connect"}
                  </button>
                  {#if listenbrainz.authFailed}
                    <button
                      type="button"
                      class="btn"
                      disabled={listenbrainz.disconnecting}
                      onclick={handleLbDisconnect}
                    >
                      Disconnect
                    </button>
                  {/if}
                </div>
                <p class="lb-hint">
                  Find your user token at
                  <button type="button" class="lb-link" onclick={openListenBrainzSettings}>
                    listenbrainz.org/settings
                  </button>.
                </p>
              </form>
            {/if}

            {#if listenbrainz.error}
              <p class="lb-error lb-full" role="alert">{listenbrainz.error}</p>
            {:else if listenbrainz.authFailed}
              <p class="lb-error lb-full" role="alert">
                Your ListenBrainz token no longer works. Waiting plays are kept. Paste a new user token from listenbrainz.org/settings and connect again, or disconnect.
              </p>
            {/if}
          </div>

          <div class="setting-row">
            <div class="row-info">
              <div class="row-label">Show my Apple Music library</div>
              <p class="row-help">
                {#if apple.loading}
                  Loading Apple Music library…
                {:else if apple.error}
                  {apple.error}
                {:else if apple.enabled && apple.status.state === "ready" && apple.count > 0}
                  {apple.status.message} · {apple.count} {apple.count === 1 ? "song" : "songs"}
                {:else}
                  {apple.status.message || "Show songs from the Apple Music app alongside your local files."}
                {/if}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={apple.enabled}
              aria-label="Show my Apple Music library"
              class="switch"
              class:on={apple.enabled}
              disabled={apple.status.state === "unsupported" || apple.status.state === "not_installed"}
              onclick={toggleApple}
            >
              <span class="thumb"></span>
            </button>
          </div>

          <div class="setting-row">
            <div class="row-info">
              <div class="row-label">Import playlists</div>
              <p class="row-help">
                Bring playlists exported from Apple Music or Spotify into your Plinth library.
              </p>
            </div>
            <button
              type="button"
              class="btn"
              disabled={!onimport}
              onclick={() => onimport?.()}
            >
              Import playlists
            </button>
          </div>
        </div>
      {:else}
        <div class="plain-section">
          <div class="setting-row">
            <div class="row-info">
              <div class="row-label">{appName}</div>
              <p class="row-help">Desktop music player for your local library.</p>
            </div>
            {#if appVersion}
              <span class="mono-val">v{appVersion}</span>
            {/if}
          </div>

          <div class="setting-row">
            <div class="row-info">
              <div class="row-label">License</div>
              <p class="row-help">Free and open-source software.</p>
            </div>
            <span class="mono-val">MIT</span>
          </div>

          <section class="shortcuts" aria-labelledby="shortcuts-heading">
            <h2 id="shortcuts-heading" class="section-title">Keyboard shortcuts</h2>
            <p class="row-help">Shortcuts active in the main window.</p>
            <div class="shortcut-list">
              {#each KEYBOARD_SHORTCUTS as sc (sc.action)}
                <div class="shortcut-row">
                  <span class="shortcut-action">{sc.action}</span>
                  <span class="shortcut-keys">
                    {#each sc.keys as key, i (key)}
                      {#if i > 0}<span class="sep">/</span>{/if}
                      <kbd class="key">{key}</kbd>
                    {/each}
                  </span>
                </div>
              {/each}
            </div>
          </section>
        </div>
      {/if}
    </div>
  </div>
</div>

<style>
  .settings-shell {
    container-type: inline-size;
    width: 100%;
    min-width: 0;
  }

  .settings-layout {
    display: grid;
    grid-template-columns: 164px minmax(0, 1fr);
    gap: 28px;
    align-items: start;
    padding-top: 12px;
  }

  .settings-nav {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding-right: 16px;
    border-right: 1px solid var(--rule);
    position: sticky;
    top: 12px;
  }
  .settings-title {
    font-size: 22px;
    font-weight: 600;
    letter-spacing: var(--display-tracking, -0.02em);
    line-height: 1.25;
    padding-left: 8px;
    color: var(--text);
  }
  .section-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .s-tab {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 34px;
    padding: 0 10px;
    border: none;
    border-radius: var(--radius-row);
    background: transparent;
    color: var(--muted);
    font-weight: 500;
    text-align: left;
    cursor: pointer;
    white-space: nowrap;
  }
  .s-tab:hover:not(.active) {
    background: var(--surface);
    color: var(--text);
  }
  .s-tab.active {
    background: var(--raised);
    color: var(--text);
    font-weight: 600;
  }
  .s-tab.active :global(svg) {
    color: var(--accent);
  }

  .settings-body {
    display: flex;
    flex-direction: column;
    gap: 18px;
    min-width: 0;
  }

  .preview-bar {
    position: sticky;
    top: 0;
    z-index: 20;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px 14px;
    padding: 10px 14px;
    border: 1px solid var(--accent);
    border-radius: var(--radius-row);
    background: var(--accent-tint);
    color: var(--text);
  }
  .preview-text {
    font-size: var(--fs-small);
  }
  .preview-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .plain-section {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .setting-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px 20px;
    padding: 16px 0;
    border-bottom: 1px solid var(--rule);
  }
  .setting-row:first-child {
    padding-top: 0;
  }
  .row-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    flex: 1 1 14rem;
  }
  .row-label {
    font-weight: 600;
    color: var(--text);
  }
  .row-help {
    margin: 0;
    font-size: var(--fs-small);
    color: var(--muted);
  }
  .mono-path {
    font-family: var(--font-num);
    color: var(--text);
    overflow-wrap: anywhere;
  }
  .mono-val {
    font-family: var(--font-num);
    font-size: var(--fs-small);
    color: var(--muted);
  }

  .switch {
    position: relative;
    flex: none;
    width: 42px;
    height: 24px;
    padding: 2px;
    border: 1px solid var(--control);
    border-radius: var(--radius-pill);
    background: var(--surface);
    cursor: pointer;
  }
  .switch.on {
    border-color: var(--accent);
    background: var(--accent);
  }
  .thumb {
    display: block;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: var(--text);
    transform: translateX(0);
    transition: transform 140ms ease;
  }
  .switch.on .thumb {
    background: var(--on-primary);
    transform: translateX(18px);
  }
  @media (prefers-reduced-motion: reduce) {
    .switch,
    .thumb {
      transition: none;
    }
  }

  .shortcuts {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-top: 20px;
  }
  .section-title {
    font-family: var(--font-display);
    font-optical-sizing: auto;
    font-size: 15px;
    font-weight: 600;
  }
  .shortcut-list {
    display: flex;
    flex-direction: column;
    margin-top: 4px;
  }
  .shortcut-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    min-height: var(--row-h);
    padding: 6px 0;
    border-bottom: 1px solid var(--rule);
  }
  .shortcut-action {
    color: var(--text);
    font-size: var(--fs-small);
  }
  .shortcut-keys {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: none;
  }
  .sep {
    font-size: 11px;
    color: var(--faint);
  }
  .key {
    padding: 2px 7px;
    border: 1px solid var(--rule);
    border-radius: var(--radius-small);
    background: var(--surface);
    font-family: var(--font-num);
    font-size: 11px;
    color: var(--text);
    white-space: nowrap;
  }

  .btn.sm {
    height: 30px;
    padding: 0 12px;
    font-size: var(--fs-small);
  }

  .lb-row {
    align-items: center;
  }
  .lb-connected {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px 14px;
    flex: none;
  }
  .lb-status {
    font-size: var(--fs-small);
    color: var(--muted);
  }
  .lb-status strong {
    color: var(--text);
    font-weight: 600;
  }
  .lb-form {
    display: flex;
    flex-direction: column;
    gap: 6px;
    flex: 1 0 100%;
    max-width: 30rem;
  }
  .lb-label {
    font-size: var(--fs-small);
    font-weight: 500;
    color: var(--muted);
  }
  .lb-input-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .lb-input {
    flex: 1 1 14rem;
    min-width: 0;
    box-sizing: border-box;
    height: 36px;
    padding: 0 12px;
    border: 1px solid var(--control);
    border-radius: var(--radius-control);
    background: var(--ground);
    color: var(--text);
  }
  .lb-input:disabled {
    opacity: 0.6;
  }
  .lb-hint {
    margin: 0;
    font-size: var(--fs-small);
    color: var(--muted);
  }
  .lb-link {
    padding: 0;
    border: none;
    background: none;
    color: var(--accent);
    font: inherit;
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }
  .lb-link:hover {
    opacity: 0.8;
  }
  .lb-error {
    margin: 0;
    font-size: var(--fs-small);
    color: var(--negative);
  }
  .lb-full {
    flex: 1 0 100%;
  }

  /* Collapse the section list into a top strip in compact windows (such as 720x480 with the app sidebar). */
  @container (max-width: 640px) {
    .settings-layout {
      grid-template-columns: minmax(0, 1fr);
      gap: 16px;
    }
    .settings-nav {
      position: static;
      padding: 0 0 12px;
      border-right: none;
      border-bottom: 1px solid var(--rule);
    }
    .settings-title {
      padding-left: 0;
    }
    .section-list {
      flex-direction: row;
      flex-wrap: wrap;
      gap: 4px;
    }
  }
</style>
