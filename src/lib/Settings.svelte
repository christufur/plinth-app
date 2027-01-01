<script lang="ts">
  import { onDestroy, onMount, untrack } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { getName, getVersion } from "@tauri-apps/api/app";
  import Palette from "@lucide/svelte/icons/palette";
  import Volume2 from "@lucide/svelte/icons/volume-2";
  import Folder from "@lucide/svelte/icons/folder";
  import Info from "@lucide/svelte/icons/info";
  import { library, pick } from "$lib/library.svelte";
  import { online, toggleOnline } from "$lib/online.svelte";
  import { theme, isBuiltin, applyTheme, install, previewTheme } from "$lib/theme.svelte";
  import {
    KEYBOARD_SHORTCUTS,
    SETTINGS_SECTIONS,
    defaultEqState,
    defaultReplayGainState,
    errorMessage,
    themeStatus,
    type AudioDevice,
    type EqState,
    type ReplayGainState,
    type SettingsSection,
  } from "$lib/settings";
  import ThemeGallery from "$lib/ThemeGallery.svelte";
  import SoundSettings from "$lib/SoundSettings.svelte";

  export type SoundController = {
    devices: readonly AudioDevice[];
    deviceId: string | null;
    eq: EqState;
    replaygain: ReplayGainState;
    loadingDevices?: boolean;
    error?: string | null;
    onrefreshdevices?: () => void;
    ondevice?: (id: string | null) => void;
    oneq?: (next: EqState) => void;
    onreplaygain?: (next: ReplayGainState) => void;
    ondismisserror?: () => void;
  };

  let {
    section = "appearance",
    onimport,
    sound,
  }: {
    section?: SettingsSection;
    onimport?: () => void;
    sound?: SoundController;
  } = $props();

  let activeSection = $state<SettingsSection>(untrack(() => section));
  $effect(() => {
    activeSection = section;
  });

  // Fallback audio state until src/lib/audio.svelte.ts is wired into Settings.
  let localDevices = $state<AudioDevice[]>([]);
  let localDeviceId = $state<string | null>(null);
  let localEq = $state<EqState>(defaultEqState());
  let localReplayGain = $state<ReplayGainState>(defaultReplayGainState());
  let localLoadingDevices = $state(false);
  let localSoundError = $state<string | null>(null);
  let devicesLoadedOnce = false;

  let appName = $state("Plinth");
  let appVersion = $state<string | null>(null);

  const sectionIcons = {
    appearance: Palette,
    sound: Volume2,
    library: Folder,
    about: Info,
  } as const;

  async function refreshLocalDevices() {
    localLoadingDevices = true;
    localSoundError = null;
    try {
      const res = await invoke<AudioDevice[]>("audio_devices");
      if (Array.isArray(res)) {
        localDevices = res;
      } else {
        localDevices = [];
        localSoundError = "Audio output devices are not available in this build yet.";
      }
    } catch (err) {
      localSoundError = `Could not load audio devices: ${errorMessage(err, "command unavailable")}`;
    } finally {
      localLoadingDevices = false;
    }
  }

  async function setLocalDevice(id: string | null) {
    localDeviceId = id;
    localSoundError = null;
    try {
      await invoke("set_audio_device", { id });
    } catch (err) {
      localSoundError = `Could not switch output device: ${errorMessage(err, "command failed")}`;
    }
  }

  async function setLocalEq(next: EqState) {
    localEq = next;
    localSoundError = null;
    try {
      await invoke("set_eq", {
        enabled: next.enabled,
        preamp: next.preamp,
        gains: next.gains,
      });
    } catch (err) {
      localSoundError = `Could not update equaliser: ${errorMessage(err, "command failed")}`;
    }
  }

  async function setLocalReplayGain(next: ReplayGainState) {
    localReplayGain = next;
    localSoundError = null;
    try {
      await invoke("set_replaygain", {
        mode: next.mode,
        preamp: next.preamp,
      });
    } catch (err) {
      localSoundError = `Could not update volume levelling: ${errorMessage(err, "command failed")}`;
    }
  }

  $effect(() => {
    if (activeSection === "sound" && !sound && !devicesLoadedOnce) {
      devicesLoadedOnce = true;
      refreshLocalDevices();
    }
  });

  onMount(async () => {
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
        <ThemeGallery />
      {:else if activeSection === "sound"}
        <SoundSettings
          devices={sound ? sound.devices : localDevices}
          deviceId={sound ? sound.deviceId : localDeviceId}
          eq={sound ? sound.eq : localEq}
          replaygain={sound ? sound.replaygain : localReplayGain}
          loadingDevices={sound ? sound.loadingDevices : localLoadingDevices}
          error={sound ? sound.error : localSoundError}
          onrefreshdevices={sound ? sound.onrefreshdevices : refreshLocalDevices}
          ondevice={sound ? sound.ondevice : setLocalDevice}
          oneq={sound ? sound.oneq : setLocalEq}
          onreplaygain={sound ? sound.onreplaygain : setLocalReplayGain}
          ondismisserror={sound ? sound.ondismisserror : () => (localSoundError = null)}
        />
      {:else if activeSection === "library"}
        <div class="plain-section">
          <div class="setting-row">
            <div class="row-info">
              <div class="row-label">Music folder</div>
              <p class="row-help">
                {#if library.folder}
                  <span class="mono-path">{library.folder}</span> · Plinth reads this folder and never moves your files.
                {:else}
                  No music folder chosen yet. Plinth reads the folder you pick and never moves your files.
                {/if}
              </p>
            </div>
            <button type="button" class="btn" onclick={pick}>Change folder</button>
          </div>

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
    letter-spacing: -0.02em;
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
