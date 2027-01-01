<script lang="ts">
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import RotateCcw from "@lucide/svelte/icons/rotate-ccw";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
  import X from "@lucide/svelte/icons/x";
  import {
    EQ_BANDS,
    EQ_LABELS,
    EQ_MAX,
    EQ_MIN,
    PREAMP_MIN,
    EQ_PRESETS,
    REPLAYGAIN_MODES,
    clampDb,
    defaultEqState,
    defaultReplayGainState,
    formatDb,
    matchEqPreset,
    normalizeGains,
    recommendedPreamp,
    type AudioDevice,
    type EqPreset,
    type EqState,
    type ReplayGainMode,
    type ReplayGainState,
  } from "$lib/settings";
  import {
    CROSSFADE_DEFAULT,
    CROSSFADE_MAX,
    CROSSFADE_MIN,
    defaultCrossfadeState,
    type CrossfadeState,
  } from "$lib/crossfade";

  let {
    devices = [],
    deviceId = null,
    eq = defaultEqState(),
    replaygain = defaultReplayGainState(),
    crossfade = defaultCrossfadeState(),
    loadingDevices = false,
    error = null,
    onrefreshdevices,
    ondevice,
    oneq,
    onreplaygain,
    oncrossfade,
    ondismisserror,
  }: {
    devices?: readonly AudioDevice[];
    deviceId?: string | null;
    eq?: EqState;
    replaygain?: ReplayGainState;
    crossfade?: CrossfadeState;
    loadingDevices?: boolean;
    error?: string | null;
    onrefreshdevices?: () => void;
    ondevice?: (id: string | null) => void;
    oneq?: (patch: Partial<EqState>) => void;
    onreplaygain?: (next: ReplayGainState) => void;
    oncrossfade?: (patch: Partial<CrossfadeState>) => void;
    ondismisserror?: () => void;
  } = $props();

  let gains = $derived(normalizeGains(eq.gains));
  let activePreset = $derived(matchEqPreset(gains));
  let defaultDevice = $derived(devices.find((d) => d.default) ?? null);
  let hasSavedUnknownDevice = $derived(
    deviceId !== null && !devices.some((d) => d.id === deviceId),
  );

  function emitEq(patch: Partial<EqState>) {
    // only what changed: a preamp in here counts as set by hand and stops it following the bands
    oneq?.(patch);
  }

  function setBand(index: number, value: number) {
    const next = [...gains];
    next[index] = clampDb(value);
    emitEq({ gains: next });
  }

  function applyPreset(preset: EqPreset) {
    const nextGains = [...preset.gains];
    emitEq({
      gains: nextGains,
      preamp: recommendedPreamp(nextGains),
    });
  }

  function resetEq() {
    emitEq({
      preamp: 0,
      gains: Array.from({ length: EQ_BANDS.length }, () => 0),
    });
  }

  function setReplayGainMode(mode: ReplayGainMode) {
    onreplaygain?.({ mode, preamp: clampDb(replaygain.preamp) });
  }

  function setReplayGainPreamp(value: number) {
    onreplaygain?.({ mode: replaygain.mode, preamp: clampDb(value) });
  }
</script>

<div class="sound">
  {#if error}
    <div class="banner error" role="alert">
      <TriangleAlert size={16} aria-hidden="true" />
      <div class="banner-body">{error}</div>
      {#if ondismisserror}
        <button type="button" class="icon sm" aria-label="Dismiss audio error" onclick={ondismisserror}>
          <X size={14} />
        </button>
      {/if}
    </div>
  {/if}

  <div class="setting-row">
    <div class="row-info">
      <label class="row-label" for="output-device">Output device</label>
      <p class="row-help">
        Choose where Plinth sends audio. If a device is unplugged, playback falls back to the system default.
      </p>
    </div>
    <div class="device-control">
      <div class="select-wrap">
        <select
          id="output-device"
          value={deviceId ?? ""}
          disabled={loadingDevices}
          onchange={(e) => ondevice?.(e.currentTarget.value || null)}
        >
          <option value="">
            {defaultDevice ? `System default (${defaultDevice.name})` : "System default"}
          </option>
          {#each devices as device (device.id)}
            <option value={device.id}>{device.name}</option>
          {/each}
          {#if hasSavedUnknownDevice && deviceId}
            <option value={deviceId}>{deviceId} (unplugged)</option>
          {/if}
        </select>
        <ChevronDown size={14} class="select-chevron" aria-hidden="true" />
      </div>
      {#if onrefreshdevices}
        <button
          type="button"
          class="icon sm"
          aria-label="Refresh output devices"
          data-tip="Refresh devices"
          data-tip-end
          disabled={loadingDevices}
          onclick={onrefreshdevices}
        >
          <RefreshCw size={15} />
        </button>
      {/if}
    </div>
  </div>

  <section class="setting-block" aria-labelledby="eq-heading">
    <div class="setting-row flush">
      <div class="row-info">
        <h2 id="eq-heading" class="row-label">Equaliser</h2>
        <p class="row-help">
          Adjust 10 bands from -12 to +12 dB. Double-click any slider or value to reset it to 0 dB.
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={eq.enabled}
        aria-label="Enable equaliser"
        class="switch"
        class:on={eq.enabled}
        onclick={() => emitEq({ enabled: !eq.enabled })}
      >
        <span class="thumb"></span>
      </button>
    </div>

    <div class="eq-panel" class:inactive={!eq.enabled}>
      <div class="eq-toolbar">
        <div class="preset-group" role="group" aria-label="Equaliser presets">
          {#each EQ_PRESETS as preset (preset.id)}
            <button
              type="button"
              class="chip"
              class:active={activePreset === preset.id}
              aria-pressed={activePreset === preset.id}
              onclick={() => applyPreset(preset)}
            >
              {preset.name}
            </button>
          {/each}
        </div>
        <button type="button" class="btn sm" onclick={resetEq}>
          <RotateCcw size={13} aria-hidden="true" />
          Reset
        </button>
      </div>

      <div class="preamp-row">
        <label class="preamp-label" for="eq-preamp">Preamp</label>
        <input
          id="eq-preamp"
          class="hslider"
          type="range"
          min={PREAMP_MIN}
          max={EQ_MAX}
          step="0.5"
          value={eq.preamp}
          aria-valuetext={formatDb(eq.preamp)}
          oninput={(e) => emitEq({ preamp: +e.currentTarget.value })}
          ondblclick={() => emitEq({ preamp: 0 })}
        />
        <span class="db-readout">{formatDb(eq.preamp)}</span>
        <button
          type="button"
          class="zero-btn"
          aria-label="Reset equaliser preamp to 0 dB"
          disabled={eq.preamp === 0}
          onclick={() => emitEq({ preamp: 0 })}
        >
          0 dB
        </button>
      </div>

      <div class="eq-bands" role="group" aria-label="10-band equaliser">
        {#each EQ_LABELS as label, i (label)}
          {@const val = gains[i]}
          <div class="eq-band">
            <button
              type="button"
              class="band-val"
              aria-label={`Reset ${label} Hz to 0 dB (currently ${formatDb(val)})`}
              data-tip="Reset to 0 dB"
              onclick={() => setBand(i, 0)}
            >
              {formatDb(val, true)}
            </button>
            <div class="vslider-wrap">
              <input
                class="vslider"
                type="range"
                min={EQ_MIN}
                max={EQ_MAX}
                step="0.5"
                value={val}
                aria-label={`${label} Hz`}
                aria-valuetext={formatDb(val)}
                oninput={(e) => setBand(i, +e.currentTarget.value)}
                ondblclick={() => setBand(i, 0)}
              />
            </div>
            <span class="band-freq">{label}</span>
          </div>
        {/each}
      </div>
      <p class="band-caption">Band frequency in Hz · double-click a slider or click a value to reset to 0 dB</p>
    </div>
  </section>

  <section class="setting-block" aria-labelledby="rg-heading">
    <div class="setting-row flush">
      <div class="row-info">
        <h2 id="rg-heading" class="row-label">Volume levelling</h2>
        <p class="row-help">Keep playback loudness steady using ReplayGain tags in your files.</p>
      </div>
      <div class="seg-group" role="group" aria-label="Volume levelling mode">
        {#each REPLAYGAIN_MODES as mode (mode.id)}
          <button
            type="button"
            class="seg-btn"
            class:active={replaygain.mode === mode.id}
            aria-pressed={replaygain.mode === mode.id}
            onclick={() => setReplayGainMode(mode.id)}
          >
            {mode.label}
          </button>
        {/each}
      </div>
    </div>

    <dl class="mode-notes">
      {#each REPLAYGAIN_MODES as mode (mode.id)}
        <div class="mode-note" class:selected={replaygain.mode === mode.id}>
          <dt>{mode.label}</dt>
          <dd>{mode.help}</dd>
        </div>
      {/each}
    </dl>

    <div class="preamp-row">
      <label class="preamp-label" for="rg-preamp">Levelling preamp</label>
      <input
        id="rg-preamp"
        class="hslider"
        type="range"
        min={EQ_MIN}
        max={EQ_MAX}
        step="0.5"
        value={replaygain.preamp}
        disabled={replaygain.mode === "off"}
        aria-valuetext={formatDb(replaygain.preamp)}
        oninput={(e) => setReplayGainPreamp(+e.currentTarget.value)}
        ondblclick={() => setReplayGainPreamp(0)}
      />
      <span class="db-readout">{formatDb(replaygain.preamp)}</span>
      <button
        type="button"
        class="zero-btn"
        aria-label="Reset levelling preamp to 0 dB"
        disabled={replaygain.mode === "off" || replaygain.preamp === 0}
        onclick={() => setReplayGainPreamp(0)}
      >
        0 dB
      </button>
    </div>
  </section>

  <section class="setting-block" aria-labelledby="crossfade-heading">
    <div class="setting-row flush">
      <div class="row-info">
        <h2 id="crossfade-heading" class="row-label">Crossfade</h2>
        <p class="row-help">
          Fade out the end of one song as the next starts. Works for your own files, not Apple Music songs. Songs that follow each other on an album still play without a gap.
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={crossfade.enabled}
        aria-label="Enable crossfade"
        class="switch"
        class:on={crossfade.enabled}
        onclick={() => oncrossfade?.({ enabled: !crossfade.enabled })}
      >
        <span class="thumb"></span>
      </button>
    </div>

    <div class="preamp-row">
      <label class="preamp-label" for="crossfade-secs">Fade length</label>
      <input
        id="crossfade-secs"
        class="hslider"
        type="range"
        min={CROSSFADE_MIN}
        max={CROSSFADE_MAX}
        step="1"
        value={crossfade.secs}
        disabled={!crossfade.enabled}
        aria-valuetext={`${crossfade.secs} ${crossfade.secs === 1 ? "second" : "seconds"}`}
        oninput={(e) => oncrossfade?.({ secs: +e.currentTarget.value })}
        ondblclick={() => oncrossfade?.({ secs: CROSSFADE_DEFAULT })}
      />
      <span class="db-readout">{crossfade.enabled ? `${crossfade.secs} s` : "Off"}</span>
    </div>
  </section>
</div>

<style>
  .sound {
    display: flex;
    flex-direction: column;
    gap: 20px;
    min-width: 0;
  }

  .banner {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 10px 12px;
    border: 1px solid var(--negative);
    border-radius: var(--radius-row);
    background: var(--surface);
    font-size: var(--fs-small);
    color: var(--text);
  }
  .banner :global(svg) {
    flex: none;
    margin-top: 2px;
    color: var(--negative);
  }
  .banner-body {
    flex: 1;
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
  .setting-row.flush {
    padding-bottom: 0;
    border-bottom: none;
  }
  .setting-block {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding-bottom: 20px;
    border-bottom: 1px solid var(--rule);
  }
  .setting-block:last-child {
    border-bottom: none;
    padding-bottom: 0;
  }

  .row-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    flex: 1 1 14rem;
  }
  .row-label {
    font-size: 13px;
    font-weight: 600;
    color: var(--text);
  }
  .row-help {
    margin: 0;
    font-size: var(--fs-small);
    color: var(--muted);
  }

  .device-control {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 0 1 20rem;
    min-width: 0;
  }
  .select-wrap {
    position: relative;
    display: flex;
    align-items: center;
    flex: 1;
    min-width: 10rem;
    max-width: 100%;
  }
  .select-wrap :global(.select-chevron) {
    position: absolute;
    right: 9px;
    color: var(--muted);
    pointer-events: none;
  }
  select {
    width: 100%;
    height: 34px;
    padding: 0 28px 0 10px;
    box-sizing: border-box;
    border: 1px solid var(--control);
    border-radius: var(--radius-control);
    background: var(--ground);
    appearance: none;
    color: var(--text);
    cursor: pointer;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* toggle switch: pill track with transform-only thumb motion */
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

  .eq-panel {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .eq-panel.inactive .vslider,
  .eq-panel.inactive .hslider {
    accent-color: var(--muted);
  }
  .eq-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .preset-group {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .chip {
    height: 28px;
    padding: 0 11px;
    border: 1px solid var(--rule);
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--muted);
    font-size: var(--fs-small);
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

  .preamp-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
  }
  .preamp-label {
    min-width: 6.5rem;
    font-size: var(--fs-small);
    font-weight: 500;
    color: var(--muted);
  }
  .hslider {
    flex: 1 1 10rem;
    min-width: 6rem;
    accent-color: var(--accent);
    cursor: pointer;
  }
  .hslider:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .db-readout {
    min-width: 4.5rem;
    text-align: right;
    font-family: var(--font-num);
    font-size: var(--fs-small);
    color: var(--text);
  }
  .zero-btn {
    height: 24px;
    padding: 0 8px;
    border: 1px solid var(--rule);
    border-radius: var(--radius-control);
    background: none;
    color: var(--muted);
    font-family: var(--font-num);
    font-size: 11px;
    cursor: pointer;
  }
  .zero-btn:hover:not(:disabled) {
    background: var(--surface);
    color: var(--text);
  }
  .zero-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .eq-bands {
    display: grid;
    grid-template-columns: repeat(10, minmax(0, 1fr));
    gap: 4px;
    padding: 12px 6px 8px;
    border-top: 1px solid var(--rule);
    border-bottom: 1px solid var(--rule);
  }
  .eq-band {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .band-val {
    all: unset;
    box-sizing: border-box;
    padding: 2px 3px;
    border-radius: var(--radius-small);
    font-family: var(--font-num);
    font-size: 11px;
    color: var(--muted);
    cursor: pointer;
    text-align: center;
    white-space: nowrap;
  }
  .band-val:hover {
    background: var(--surface);
    color: var(--text);
  }
  .band-val:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .vslider-wrap {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 132px;
    width: 100%;
  }
  .vslider {
    writing-mode: vertical-lr;
    direction: rtl;
    width: 22px;
    height: 126px;
    margin: 0;
    accent-color: var(--accent);
    cursor: pointer;
  }
  .band-freq {
    font-family: var(--font-num);
    font-size: 11px;
    color: var(--faint);
    white-space: nowrap;
  }
  .band-caption {
    margin: -6px 0 0;
    font-size: 11px;
    color: var(--faint);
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

  .mode-notes {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 0;
  }
  .mode-note {
    display: grid;
    grid-template-columns: 4.2rem minmax(0, 1fr);
    gap: 10px;
    align-items: baseline;
    font-size: var(--fs-small);
    color: var(--muted);
  }
  .mode-note.selected {
    color: var(--text);
  }
  .mode-note dt {
    font-weight: 600;
  }
  .mode-note dd {
    margin: 0;
  }

  .btn.sm {
    height: 30px;
    padding: 0 12px;
    font-size: var(--fs-small);
  }
  .icon.sm {
    width: 30px;
    height: 30px;
  }
</style>
