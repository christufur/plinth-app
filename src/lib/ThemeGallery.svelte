<script lang="ts">
  import { tick } from "svelte";
  import { ask } from "@tauri-apps/plugin-dialog";
  import { openUrl } from "@tauri-apps/plugin-opener";
  import Search from "@lucide/svelte/icons/search";
  import Upload from "@lucide/svelte/icons/upload";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
  import WifiOff from "@lucide/svelte/icons/wifi-off";
  import ExternalLink from "@lucide/svelte/icons/external-link";
  import X from "@lucide/svelte/icons/x";
  import { TAGS, type Theme, type ThemeTag } from "$lib/themes";
  import {
    theme,
    isBuiltin,
    setMode,
    applyTheme,
    previewTheme,
    install,
    uninstall,
    importTheme,
    exportTheme,
    refreshGallery,
    type ThemeMode,
  } from "$lib/theme.svelte";
  import { online, toggleOnline } from "$lib/online.svelte";
  import {
    SUBMIT_THEME_URL,
    buildContrastWarning,
    errorMessage,
    filterThemes,
    themeStatus,
    type ContrastWarning,
  } from "$lib/settings";
  import ThemeCard from "$lib/ThemeCard.svelte";

  const MAX_THEME_FILE_BYTES = 256 * 1024;
  const MODES: readonly { id: ThemeMode; label: string }[] = [
    { id: "system", label: "System" },
    { id: "light", label: "Light" },
    { id: "dark", label: "Dark" },
  ];

  let tab = $state<"installed" | "gallery">("installed");
  let query = $state("");
  let selectedTag = $state<ThemeTag | null>(null);
  let galleryState = $state<"idle" | "loading" | "ready" | "offline" | "failed">("idle");
  let galleryError = $state<string | null>(null);
  let importError = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let contrastWarning = $state<ContrastWarning | null>(null);
  let warningSource = $state<"preview" | "import" | null>(null);
  let showSubmitUrl = $state(false);
  let fileInput = $state<HTMLInputElement>();
  let warningEl = $state<HTMLDivElement>();

  // Built-in themes stay visible even if a gallery refresh fails or returns empty.
  let builtins = $derived(theme.installed.filter((t) => isBuiltin(t.id)));
  let sourceList = $derived(
    tab === "installed" ? theme.installed : theme.gallery.length ? theme.gallery : builtins,
  );
  let shown = $derived(filterThemes(sourceList, query, selectedTag));
  let hasFilters = $derived(query.trim().length > 0 || selectedTag !== null);

  async function loadGallery() {
    galleryError = null;
    if (!online.enabled) {
      await refreshGallery();
      galleryState = "offline";
      return;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      await refreshGallery();
      galleryState = "offline";
      return;
    }
    galleryState = "loading";
    try {
      await refreshGallery();
      galleryState = "ready";
    } catch (err) {
      galleryState = "failed";
      galleryError = errorMessage(err, "Could not load the theme gallery.");
    }
  }

  function openGalleryTab() {
    tab = "gallery";
    loadGallery();
  }

  // Keep the gallery offline state in sync if online lookups are toggled elsewhere.
  $effect(() => {
    const isOnline = online.enabled;
    if (tab === "gallery" && !isOnline) {
      galleryState = "offline";
    }
  });

  // Clear preview-only contrast warnings once the preview is cancelled.
  $effect(() => {
    if (!theme.preview && warningSource === "preview") {
      contrastWarning = null;
      warningSource = null;
    }
  });

  function setWarning(t: Theme, source: "preview" | "import") {
    contrastWarning = buildContrastWarning(t);
    warningSource = contrastWarning ? source : null;
    if (contrastWarning) {
      tick().then(() => warningEl?.scrollIntoView({ block: "nearest" }));
    }
  }

  function handlePreview(t: Theme) {
    importError = null;
    if (theme.preview?.id === t.id) {
      previewTheme(null);
      contrastWarning = null;
      warningSource = null;
      return;
    }
    previewTheme(t);
    setWarning(t, "preview");
  }

  function handleApply(t: Theme) {
    importError = null;
    try {
      if (!isBuiltin(t.id)) {
        const status = themeStatus(t, theme.installed, isBuiltin);
        if (!status.installed || status.updatable) install(t);
      }
      applyTheme(t.id);
      setWarning(t, "import");
      notice = `Applied "${t.name}".`;
    } catch (err) {
      importError = errorMessage(err, `Could not apply "${t.name}".`);
    }
  }

  function handleInstall(t: Theme) {
    importError = null;
    try {
      const installedTheme = install(t);
      setWarning(installedTheme, "import");
      notice = `Installed "${installedTheme.name}".`;
    } catch (err) {
      importError = errorMessage(err, `Could not install "${t.name}".`);
    }
  }

  function handleUpdate(t: Theme) {
    importError = null;
    try {
      const updated = install(t);
      setWarning(updated, "import");
      notice = `Updated "${updated.name}" to v${updated.version}.`;
    } catch (err) {
      importError = errorMessage(err, `Could not update "${t.name}".`);
    }
  }

  async function handleRemove(t: Theme) {
    if (isBuiltin(t.id)) return;
    let confirmed = true;
    try {
      confirmed = await ask(`Remove "${t.name}"?`, { title: "Remove theme", kind: "warning" });
    } catch {
      confirmed = true;
    }
    if (!confirmed) return;
    if (theme.preview?.id === t.id) {
      previewTheme(null);
      contrastWarning = null;
    }
    if (uninstall(t.id)) {
      notice = `Removed "${t.name}".`;
    }
  }

  function handleExport(t: Theme) {
    importError = null;
    try {
      const json = exportTheme(t.id);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${t.id}.json`;
      link.click();
      URL.revokeObjectURL(url);
      notice = `Exported "${t.name}" to ${t.id}.json.`;
    } catch (err) {
      importError = errorMessage(err, `Could not export "${t.name}".`);
    }
  }

  async function handleImportChange(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;

    importError = null;
    notice = null;
    if (file.size > MAX_THEME_FILE_BYTES) {
      importError = "Theme file is too large (limit is 256 KB).";
      return;
    }

    try {
      const text = await file.text();
      const imported = importTheme(text);
      setWarning(imported, "import");
      tab = "installed";
      notice = `Imported "${imported.name}".`;
    } catch (err) {
      importError = errorMessage(err, "Could not import that theme file.");
    }
  }

  async function openSubmitGuide() {
    try {
      await openUrl(SUBMIT_THEME_URL);
    } catch {
      showSubmitUrl = true;
    }
  }

  function clearFilters() {
    query = "";
    selectedTag = null;
  }

  function enableOnlineAndRefresh() {
    if (!online.enabled) toggleOnline();
    loadGallery();
  }
</script>

<div class="appearance">
  <div class="setting-row">
    <div class="row-info">
      <div class="row-label">Color mode</div>
      <p class="row-help">Follow your system setting, or lock Plinth to light or dark.</p>
    </div>
    <div class="seg-group" role="group" aria-label="Color mode">
      {#each MODES as m (m.id)}
        <button
          type="button"
          class="seg-btn"
          class:active={theme.mode === m.id}
          aria-pressed={theme.mode === m.id}
          onclick={() => setMode(m.id)}
        >
          {m.label}
        </button>
      {/each}
    </div>
  </div>

  <section class="gallery-section" aria-labelledby="themes-heading">
    <div class="gallery-head">
      <div>
        <h2 id="themes-heading" class="section-title">Themes</h2>
        <p class="row-help">
          Colour and typography packs with light and dark pairs. Press
          <kbd class="key">Ctrl/⌘+Shift+0</kbd> anytime to restore the default theme.
        </p>
      </div>
      <div class="head-controls">
        <div class="seg-group" role="group" aria-label="Theme source">
          <button
            type="button"
            class="seg-btn"
            class:active={tab === "installed"}
            aria-pressed={tab === "installed"}
            onclick={() => (tab = "installed")}
          >
            Installed ({theme.installed.length})
          </button>
          <button
            type="button"
            class="seg-btn"
            class:active={tab === "gallery"}
            aria-pressed={tab === "gallery"}
            onclick={openGalleryTab}
          >
            Gallery
          </button>
        </div>

        <input
          bind:this={fileInput}
          class="sr-only"
          type="file"
          accept=".json,application/json"
          aria-label="Import theme JSON file"
          onchange={handleImportChange}
        />
        <button type="button" class="btn sm" onclick={() => fileInput?.click()}>
          <Upload size={14} aria-hidden="true" />
          Import theme
        </button>
      </div>
    </div>

    <div class="filter-bar">
      <label class="search-box">
        <Search size={14} aria-hidden="true" />
        <input
          type="search"
          placeholder="Filter by name or tag"
          aria-label="Filter themes by name or tag"
          bind:value={query}
        />
      </label>

      <div class="tag-strip" role="group" aria-label="Filter by tag">
        <button
          type="button"
          class="chip"
          class:active={selectedTag === null}
          aria-pressed={selectedTag === null}
          onclick={() => (selectedTag = null)}
        >
          All
        </button>
        {#each TAGS as tag (tag)}
          <button
            type="button"
            class="chip"
            class:active={selectedTag === tag}
            aria-pressed={selectedTag === tag}
            onclick={() => (selectedTag = selectedTag === tag ? null : tag)}
          >
            {tag}
          </button>
        {/each}
      </div>

      {#if tab === "gallery"}
        <button
          type="button"
          class="btn sm"
          disabled={galleryState === "loading"}
          onclick={loadGallery}
        >
          <RefreshCw size={14} aria-hidden="true" />
          {galleryState === "loading" ? "Loading…" : "Refresh"}
        </button>
      {/if}
    </div>

    {#if contrastWarning}
      <div class="banner warning" role="alert" bind:this={warningEl}>
        <TriangleAlert size={16} aria-hidden="true" />
        <div class="banner-body">
          <strong>Low contrast in {contrastWarning.themeName}</strong>
          <p>
            {contrastWarning.count === 1 ? "1 colour pair falls" : `${contrastWarning.count} colour pairs fall`}
            below readable contrast: {contrastWarning.pairs.join("; ")}{#if contrastWarning.more > 0}; and {contrastWarning.more} more{/if}.
            You can still use this theme. Press <kbd class="key">Ctrl/⌘+Shift+0</kbd> anytime to restore the default theme.
          </p>
        </div>
        <button
          type="button"
          class="icon sm"
          aria-label="Dismiss contrast warning"
          onclick={() => (contrastWarning = null)}
        >
          <X size={14} />
        </button>
      </div>
    {/if}

    {#if importError}
      <div class="banner error" role="alert">
        <TriangleAlert size={16} aria-hidden="true" />
        <div class="banner-body">{importError}</div>
        <button
          type="button"
          class="icon sm"
          aria-label="Dismiss error"
          onclick={() => (importError = null)}
        >
          <X size={14} />
        </button>
      </div>
    {/if}

    {#if notice}
      <div class="banner info" role="status">
        <div class="banner-body">{notice}</div>
        <button
          type="button"
          class="icon sm"
          aria-label="Dismiss message"
          onclick={() => (notice = null)}
        >
          <X size={14} />
        </button>
      </div>
    {/if}

    {#if tab === "gallery" && galleryState === "loading"}
      <div class="banner info" role="status">
        <div class="banner-body">Loading themes from the online gallery… Built-in themes stay available below.</div>
      </div>
    {:else if tab === "gallery" && galleryState === "offline"}
      <div class="banner info" role="status">
        <WifiOff size={16} aria-hidden="true" />
        <div class="banner-body">
          {#if !online.enabled}
            Online lookups are off, so community themes are not fetched. Showing built-in themes.
          {:else}
            You are offline. Showing built-in themes.
          {/if}
        </div>
        {#if !online.enabled}
          <button type="button" class="btn sm" onclick={enableOnlineAndRefresh}>Turn on lookups</button>
        {:else}
          <button type="button" class="btn sm" onclick={loadGallery}>Retry</button>
        {/if}
      </div>
    {:else if tab === "gallery" && galleryState === "failed"}
      <div class="banner error" role="alert">
        <TriangleAlert size={16} aria-hidden="true" />
        <div class="banner-body">
          {galleryError ?? "Could not reach the theme gallery."} Showing built-in themes instead.
        </div>
        <button type="button" class="btn sm" onclick={loadGallery}>Retry</button>
      </div>
    {/if}

    {#if shown.length > 0}
      <div class="theme-grid">
        {#each shown as item (item.id)}
          {@const status = themeStatus(item, theme.installed, isBuiltin)}
          <ThemeCard
            {item}
            mode={theme.resolved}
            active={theme.id === item.id}
            previewing={theme.preview?.id === item.id}
            installed={status.installed}
            builtin={status.builtin}
            updatable={status.updatable}
            installedVersion={status.installedVersion}
            onpreview={handlePreview}
            onapply={handleApply}
            oninstall={handleInstall}
            onupdate={handleUpdate}
            onremove={handleRemove}
            onexport={handleExport}
          />
        {/each}
      </div>
    {:else}
      <div class="empty-state">
        <p class="empty-msg">
          {#if hasFilters}
            No themes match your current filter.
          {:else}
            No themes are available in this view yet.
          {/if}
        </p>
        {#if hasFilters}
          <button type="button" class="btn sm" onclick={clearFilters}>Clear filter</button>
        {/if}
      </div>
    {/if}

    <div class="submit-row">
      <p class="row-help">
        Want to share a theme? Read the submission guide on GitHub:
        <button type="button" class="text-link" onclick={openSubmitGuide}>
          Submit a theme
          <ExternalLink size={12} aria-hidden="true" />
        </button>
      </p>
      {#if showSubmitUrl}
        <p class="submit-url">{SUBMIT_THEME_URL}</p>
      {/if}
    </div>
  </section>
</div>

<style>
  .appearance {
    display: flex;
    flex-direction: column;
    gap: 20px;
    min-width: 0;
  }

  .setting-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px 20px;
    padding-bottom: 18px;
    border-bottom: 1px solid var(--rule);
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

  .seg-group {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 3px;
    border-radius: var(--radius-pill);
    background: var(--surface);
    flex: none;
  }
  .seg-btn {
    height: 28px;
    padding: 0 12px;
    border: none;
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--muted);
    font-size: var(--fs-small);
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
  }
  .seg-btn:hover:not(.active) {
    color: var(--text);
  }
  .seg-btn.active {
    background: var(--ground);
    color: var(--text);
    font-weight: 600;
  }

  .gallery-section {
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: 0;
  }
  .gallery-head {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px 16px;
  }
  .section-title {
    font-size: 16px;
    font-weight: 600;
    margin-bottom: 2px;
  }
  .head-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .filter-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
  }
  .search-box {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1 1 12rem;
    max-width: 18rem;
    height: 32px;
    padding: 0 10px;
    box-sizing: border-box;
    border-radius: var(--radius-pill);
    background: var(--surface);
    color: var(--muted);
  }
  .search-box:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .search-box input {
    flex: 1;
    min-width: 0;
    border: none;
    outline: none;
    background: none;
    color: var(--text);
    font-size: var(--fs-small);
  }
  .search-box input::placeholder {
    color: var(--faint);
  }

  .tag-strip {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    flex: 1 1 auto;
  }
  .chip {
    height: 26px;
    padding: 0 10px;
    border: 1px solid var(--rule);
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--muted);
    font-family: var(--font-num);
    font-size: 11px;
    cursor: pointer;
    white-space: nowrap;
  }
  .chip:hover:not(.active) {
    background: var(--surface);
    color: var(--text);
  }
  .chip.active {
    border-color: var(--accent);
    background: var(--accent-tint);
    color: var(--accent);
    font-weight: 600;
  }

  .banner {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 10px 12px;
    border: 1px solid var(--rule);
    border-radius: var(--radius-row);
    background: var(--surface);
    font-size: var(--fs-small);
    color: var(--text);
  }
  .banner :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .banner.warning,
  .banner.error {
    border-color: var(--negative);
  }
  .banner.warning :global(svg),
  .banner.error :global(svg) {
    color: var(--negative);
  }
  .banner-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .banner-body p {
    margin: 0;
    color: var(--muted);
  }

  .theme-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 230px), 1fr));
    gap: 14px;
  }

  .empty-state {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 20px 16px;
    border: 1px dashed var(--control);
    border-radius: var(--radius-row);
  }
  .empty-msg {
    margin: 0;
    color: var(--muted);
  }

  .submit-row {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-top: 12px;
    border-top: 1px solid var(--rule);
  }
  .text-link {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0;
    margin-left: 4px;
    border: none;
    background: none;
    color: var(--accent);
    font-size: inherit;
    font-weight: 500;
    text-decoration: underline;
    cursor: pointer;
  }
  .submit-url {
    margin: 0;
    font-family: var(--font-num);
    font-size: 11px;
    color: var(--muted);
    user-select: all;
    overflow-wrap: anywhere;
  }

  .key {
    padding: 1px 5px;
    border-radius: var(--radius-small);
    background: var(--raised);
    font-family: var(--font-num);
    font-size: 11px;
    color: var(--text);
  }
  .btn.sm {
    height: 30px;
    padding: 0 12px;
    font-size: var(--fs-small);
  }
  .icon.sm {
    width: 26px;
    height: 26px;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
</style>
