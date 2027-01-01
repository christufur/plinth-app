//! The audio thread: owns the output device and the [`rodio::Player`], and plays whatever the
//! frontend tells it to.
//!
//! The frontend talks to it through the [`Sender<Cmd>`] that [`spawn`] returns, and hears back
//! through Tauri events:
//!
//! | Event                  | Payload                    | Sent when                                              |
//! |------------------------|----------------------------|--------------------------------------------------------|
//! | `track_changed`        | path (`String`)            | a track starts, by [`Cmd::Play`] or a gapless hand-over |
//! | `state_changed`        | `"playing"` / `"paused"`   | playback starts, pauses or resumes                     |
//! | `position`             | `(secs, duration)`         | every tick (about 100 ms) while a track is loaded      |
//! | `track_ended`          | path (`String`)            | the player ran dry after playing that track            |
//! | `play_failed`          | path (`String`)            | a file to play is missing or not decodable             |
//! | `audio_device_changed` | [`DeviceChanged`]          | the active output switches, falls back, or recovers    |
//!
//! The queue itself lives in the frontend. Gapless playback works by staging the next track with
//! [`Cmd::Preload`]: it is decoded and appended behind the current one, so rodio runs straight
//! from one into the other with no silence. A staged track is wrapped in [`Staged`] so it can be
//! cancelled before it plays, and so the thread can tell when the hand-over happened.
//!
//! Every decoded source is wrapped in a per-track [`GainSource`] (ReplayGain) and the live
//! [`EqSource`] (10-band equalizer) before it reaches the player.
use crate::eq::{EqSource, EqState};
use crate::replaygain::{GainSource, ReplayGain, ReplayGainState};
use rodio::cpal::traits::{DeviceTrait, HostTrait};
use std::collections::HashSet;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

/// How many 100 ms ticks between periodic device-list checks (~2 seconds) when a specific device
/// is preferred or no output device is currently open.
const DEVICE_CHECK_TICKS: u32 = 20;

/// Cooldown ticks (~1 second) after a stream error reopen so a broken driver cannot busy-loop.
const ERROR_RETRY_COOLDOWN_TICKS: u32 = 10;

/// One audio output device reported to the frontend.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct AudioDevice {
    /// Stable cpal device identifier (`host:device_id`), passed back to `set_audio_device`.
    pub id: String,
    /// Human-readable device name.
    pub name: String,
    /// Whether this device is currently the system's default output.
    pub default: bool,
}

/// Payload emitted with `audio_device_changed` when the active output switches or falls back.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct DeviceChanged {
    /// The user's chosen device id, kept even while on fallback (`None` = system default).
    pub preferred: Option<String>,
    /// The device id currently playing audio, or `None` when no output is open.
    pub active: Option<String>,
    /// `true` when the preferred device is unavailable or failed and playback fell back.
    pub fallback: bool,
}

/// Which output device the audio thread should open given the user's preference and available
/// devices.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DeviceTarget {
    /// Open the user's preferred device with this id.
    Preferred(String),
    /// The preferred device is missing; open the system default while keeping the preference.
    FallbackToDefault,
    /// Follow the system default device.
    SystemDefault,
    /// No output device is available.
    Unavailable,
}

/// Pure device selection logic: decides what to open for `preferred` given `devices`.
pub fn resolve_device_target(preferred: Option<&str>, devices: &[AudioDevice]) -> DeviceTarget {
    if devices.is_empty() {
        return DeviceTarget::Unavailable;
    }
    match preferred {
        None => DeviceTarget::SystemDefault,
        Some(wanted) => {
            if devices.iter().any(|d| d.id == wanted) {
                DeviceTarget::Preferred(wanted.to_owned())
            } else {
                DeviceTarget::FallbackToDefault
            }
        }
    }
}

/// Pure device recovery logic: decides whether the audio thread should reopen the output sink.
///
/// Reopens when the active stream errored, when the chosen device vanished, when playback is on
/// fallback (or disconnected) and the preferred device returned, or when following system default
/// with no open sink and a device becomes available. A preferred device that is listed but would not
/// open (`refused`) is left alone, or every check would interrupt the fallback that plays.
pub fn needs_reopen(
    preferred: Option<&str>,
    active: Option<&str>,
    fallback: bool,
    refused: bool,
    stream_failed: bool,
    devices: &[AudioDevice],
) -> bool {
    if stream_failed {
        return true;
    }
    match (preferred, active) {
        (Some(wanted), _) if ((fallback && !refused) || active.is_none()) && devices.iter().any(|d| d.id == wanted) => true,
        (Some(wanted), Some(act)) if act == wanted && !devices.iter().any(|d| d.id == wanted) => true,
        (None, None) if !devices.is_empty() => true,
        _ => false,
    }
}

/// Builds the [`DeviceChanged`] status for a completed open attempt.
pub fn device_changed_state(
    preferred: Option<&str>,
    opened_id: Option<&str>,
    opened_preferred: bool,
) -> DeviceChanged {
    DeviceChanged {
        preferred: preferred.map(str::to_owned),
        active: opened_id.map(str::to_owned),
        fallback: preferred.is_some() && !opened_preferred,
    }
}

/// Enumerates all available audio output devices, default first and then sorted by name.
pub fn list_devices() -> Vec<AudioDevice> {
    let host = rodio::cpal::default_host();
    let default_dev = host.default_output_device();
    let default_id = default_dev.as_ref().and_then(|d| d.id().ok());
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut push_dev = |dev: rodio::cpal::Device| {
        let Ok(id) = dev.id() else {
            return;
        };
        let id_str = id.to_string();
        if !seen.insert(id_str.clone()) {
            return;
        }
        let name = dev
            .description()
            .map(|d| d.name().to_string())
            .unwrap_or_else(|_| id_str.clone());
        let default = default_id.as_ref().is_some_and(|def| def == &id);
        out.push(AudioDevice {
            id: id_str,
            name,
            default,
        });
    };
    if let Ok(devices) = host.output_devices() {
        for dev in devices {
            push_dev(dev);
        }
    }
    if let Some(dev) = default_dev {
        push_dev(dev);
    }
    out.sort_by(|a, b| {
        b.default
            .cmp(&a.default)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.id.cmp(&b.id))
    });
    out
}

/// A request to the audio thread, sent over the channel [`spawn`] returns.
pub enum Cmd {
    /// Stop whatever is playing (and drop any staged track), then play the file at this path,
    /// starting this many seconds in (clamped to its length). Emits `track_changed` and
    /// `state_changed`, or `play_failed` if the file cannot be decoded.
    Play(String, f64),
    /// Stage this file to start the moment the current track ends, replacing any earlier staged
    /// one. `None` only cancels the staged track. Ignored when nothing is playing.
    Preload(Option<String>),
    /// Pause playback, keeping the position.
    Pause,
    /// Resume after [`Cmd::Pause`].
    Resume,
    /// Stop playback immediately and drop any staged track without emitting `track_ended`.
    Stop,
    /// Jump to this many seconds into the current track, clamped to its length.
    Seek(f64),
    /// Set the output volume, clamped to `0.0..=1.0`.
    Volume(f32),
    /// Switch to the output device with this id, or `None` to follow the system default.
    SetDevice(Option<String>),
}

/// A file decoded by rodio, read through a buffer.
type Decoded = rodio::Decoder<std::io::BufReader<std::fs::File>>;

/// Opens and decodes the file at `path`, returning the decoder and the track length in seconds
/// (`0.0` when the format does not say).
///
/// Returns `None` when the file is missing or is not audio rodio can read.
fn decode(path: &str) -> Option<(Decoded, f64)> {
    let src = Decoded::try_from(std::fs::File::open(path).ok()?).ok()?;
    let secs = rodio::Source::total_duration(&src).map_or(0.0, |d| d.as_secs_f64());
    Some((src, secs))
}

/// Wraps a decoded source with its per-track ReplayGain and the shared live equalizer.
fn wrap_source(
    src: Decoded,
    rg: ReplayGain,
    rg_state: &Arc<ReplayGainState>,
    eq_state: &Arc<EqState>,
) -> EqSource<GainSource<Decoded>> {
    EqSource::new(GainSource::new(src, rg, Arc::clone(rg_state)), Arc::clone(eq_state))
}

/// A source queued behind the current track that the audio thread can still drop before it plays.
///
/// rodio offers no way to remove a source once it is appended, so cancelling works from the
/// inside: when `cancel` is set and no sample has come out yet, the source reports itself empty
/// and the player moves past it at once. The first sample it yields sets `started`, which is how
/// the thread learns that playback has handed over to this track.
struct Staged<S> {
    /// The decoded track itself.
    inner: S,
    /// Set by the thread to drop this source before it plays. Ignored once it has started.
    cancel: Arc<AtomicBool>,
    /// Set by this source when its first sample is played.
    started: Arc<AtomicBool>,
}

/// Yields the inner source's samples, unless it was cancelled before it started.
impl<S: Iterator<Item = rodio::Sample>> Iterator for Staged<S> {
    type Item = S::Item;

    fn next(&mut self) -> Option<S::Item> {
        // once a sample is out it is the track on now, so a late cancel must not cut it short
        if !self.started.load(Ordering::SeqCst) && self.cancel.load(Ordering::SeqCst) {
            return None;
        }
        let sample = self.inner.next();
        if sample.is_some() {
            self.started.store(true, Ordering::SeqCst);
        }
        sample
    }
}

/// Passes everything through to the inner source, so a staged track keeps its format, length and
/// seeking.
impl<S: rodio::Source> rodio::Source for Staged<S> {
    fn current_span_len(&self) -> Option<usize> {
        self.inner.current_span_len()
    }

    fn channels(&self) -> rodio::ChannelCount {
        self.inner.channels()
    }

    fn sample_rate(&self) -> rodio::SampleRate {
        self.inner.sample_rate()
    }

    fn total_duration(&self) -> Option<Duration> {
        self.inner.total_duration()
    }

    fn try_seek(&mut self, pos: Duration) -> Result<(), rodio::source::SeekError> {
        self.inner.try_seek(pos)
    }
}

/// The audio thread's record of the track staged behind the current one: the [`Staged`] source
/// itself is owned by the player, so this keeps the other end of its flags.
struct Preloaded {
    /// The staged file, sent with `track_changed` when it starts.
    path: String,
    /// Its length in seconds, which becomes the reported duration once it starts.
    secs: f64,
    /// Shared with the [`Staged`] source; set to cancel it.
    cancel: Arc<AtomicBool>,
    /// Shared with the [`Staged`] source; set once it starts playing.
    started: Arc<AtomicBool>,
}

/// An open OS audio sink and the [`rodio::Player`] attached to its mixer.
struct AudioOutput {
    /// Kept alive for the lifetime of playback; dropping stops the OS stream.
    _sink: rodio::MixerDeviceSink,
    player: rodio::Player,
    /// The cpal id of the device this sink opened.
    active_id: Option<String>,
    /// `true` when the user preferred another device and this sink is the system default fallback.
    fallback: bool,
    /// `true` when the preferred device was there but would not open. Cleared when it leaves the list,
    /// so plugging it in again gives it a new try.
    refused: bool,
    /// Set by the cpal stream error callback when the device disconnects or fails.
    stream_error: Arc<AtomicBool>,
}

fn open_cpal_device(
    device: rodio::cpal::Device,
    err_flag: Arc<AtomicBool>,
) -> Result<rodio::MixerDeviceSink, rodio::DeviceSinkError> {
    let mut sink = rodio::DeviceSinkBuilder::from_device(device)?
        .with_error_callback(move |err| {
            eprintln!("Audio stream error: {err}");
            err_flag.store(true, Ordering::SeqCst);
        })
        .open_sink_or_fallback()?;
    // intentional drops happen on every device switch; keep stderr clean
    sink.log_on_drop(false);
    Ok(sink)
}

fn open_default_sink(err_flag: Arc<AtomicBool>) -> Option<(rodio::MixerDeviceSink, Option<String>)> {
    let host = rodio::cpal::default_host();
    if let Some(dev) = host.default_output_device() {
        let id = dev.id().ok().map(|i| i.to_string());
        if let Ok(sink) = open_cpal_device(dev, Arc::clone(&err_flag)) {
            return Some((sink, id));
        }
    }
    // fall back to the first non-null output device, mirroring rodio::open_default_sink
    let devices = host.output_devices().ok()?;
    for dev in devices {
        let is_null = dev
            .description()
            .ok()
            .and_then(|d| d.driver().map(|drv| drv == "null"))
            .unwrap_or(false);
        if is_null {
            continue;
        }
        let id = dev.id().ok().map(|i| i.to_string());
        if let Ok(sink) = open_cpal_device(dev, Arc::clone(&err_flag)) {
            return Some((sink, id));
        }
    }
    None
}

fn open_output(preferred: Option<&str>, volume: f32) -> Option<AudioOutput> {
    let devices = list_devices();
    let target = resolve_device_target(preferred, &devices);
    let err_flag = Arc::new(AtomicBool::new(false));
    let refused = matches!(target, DeviceTarget::Preferred(_));
    let (sink, active_id, fallback) = match target {
        DeviceTarget::Unavailable => return None,
        DeviceTarget::Preferred(wanted) => {
            let host = rodio::cpal::default_host();
            let opened = host.output_devices().ok().and_then(|devs| {
                devs.into_iter()
                    .find(|d| d.id().ok().map(|i| i.to_string()).as_deref() == Some(wanted.as_str()))
                    .and_then(|dev| open_cpal_device(dev, Arc::clone(&err_flag)).ok())
            });
            if let Some(sink) = opened {
                (sink, Some(wanted), false)
            } else {
                // preferred device failed to open: fall back to the system default
                let (sink, active_id) = open_default_sink(Arc::clone(&err_flag))?;
                (sink, active_id, true)
            }
        }
        DeviceTarget::FallbackToDefault => {
            let (sink, active_id) = open_default_sink(Arc::clone(&err_flag))?;
            (sink, active_id, true)
        }
        DeviceTarget::SystemDefault => {
            let (sink, active_id) = open_default_sink(Arc::clone(&err_flag))?;
            (sink, active_id, false)
        }
    };
    let player = rodio::Player::connect_new(sink.mixer());
    player.set_volume(volume);
    Some(AudioOutput {
        _sink: sink,
        player,
        active_id,
        fallback,
        refused: refused && fallback,
        stream_error: err_flag,
    })
}

/// Owns the audio thread's playback state, output sink, and device recovery logic.
struct Engine {
    app: AppHandle,
    eq_state: Arc<EqState>,
    rg_state: Arc<ReplayGainState>,
    output: Option<AudioOutput>,
    preferred_device: Option<String>,
    current_path: Option<String>,
    duration: f64,
    pos_offset: f64,
    last_pos: f64,
    paused: bool,
    was_playing: bool,
    volume: f32,
    preloaded: Option<Preloaded>,
    device_check_ticks: u32,
    error_cooldown_ticks: u32,
    last_device_event: Option<DeviceChanged>,
}

impl Engine {
    fn new(app: AppHandle, eq_state: Arc<EqState>, rg_state: Arc<ReplayGainState>) -> Self {
        let output = open_output(None, 1.0);
        if output.is_none() {
            eprintln!("No audio device");
        }
        let initial_event = device_changed_state(
            None,
            output.as_ref().and_then(|o| o.active_id.as_deref()),
            output.is_some(),
        );
        Self {
            app,
            eq_state,
            rg_state,
            output,
            preferred_device: None,
            current_path: None,
            duration: 0.0,
            pos_offset: 0.0,
            last_pos: 0.0,
            paused: false,
            was_playing: false,
            volume: 1.0,
            preloaded: None,
            device_check_ticks: 0,
            error_cooldown_ticks: 0,
            last_device_event: Some(initial_event),
        }
    }

    fn current_pos(&self) -> f64 {
        let Some(out) = &self.output else {
            return self.last_pos;
        };
        if out.player.empty() {
            return self.last_pos;
        }
        let pos = self.pos_offset + out.player.get_pos().as_secs_f64();
        if self.duration > 0.0 {
            pos.min(self.duration)
        } else {
            pos
        }
    }

    fn emit_device_changed(&mut self, force: bool) {
        let opened_preferred = self.output.as_ref().is_some_and(|o| !o.fallback);
        let event = device_changed_state(
            self.preferred_device.as_deref(),
            self.output.as_ref().and_then(|o| o.active_id.as_deref()),
            opened_preferred,
        );
        if force || self.last_device_event.as_ref() != Some(&event) {
            self.last_device_event = Some(event.clone());
            let _ = self.app.emit("audio_device_changed", event);
        }
    }

    /// Checks whether the player moved on to the staged track by itself and announces it.
    fn announce_switch(&mut self) -> bool {
        if !self.preloaded.as_ref().is_some_and(|p| p.started.load(Ordering::SeqCst)) {
            return false;
        }
        let p = self.preloaded.take().unwrap();
        self.current_path = Some(p.path.clone());
        self.duration = p.secs;
        self.pos_offset = 0.0;
        self.last_pos = 0.0;
        let _ = self.app.emit("track_changed", &p.path);
        true
    }

    fn stage_track(&mut self, path: String) {
        let Some(out) = &self.output else {
            return;
        };
        if out.player.empty() {
            return;
        }
        if let Some((inner, secs)) = decode(&path) {
            let rg = crate::replaygain::read_from_path(Path::new(&path));
            let inner = wrap_source(inner, rg, &self.rg_state, &self.eq_state);
            let cancel = Arc::new(AtomicBool::new(false));
            let started = Arc::new(AtomicBool::new(false));
            out.player.append(Staged {
                inner,
                cancel: Arc::clone(&cancel),
                started: Arc::clone(&started),
            });
            self.preloaded = Some(Preloaded { path, secs, cancel, started });
        }
    }

    /// Reopens the output sink for `preferred_device`, preserving the current track, position,
    /// play/pause state and staged track.
    fn reopen(&mut self, force_emit: bool) {
        let had_loaded = self.output.as_ref().is_some_and(|o| !o.player.empty());
        let resume_pos = if had_loaded { self.current_pos() } else { self.last_pos };
        let was_paused = if had_loaded {
            self.output.as_ref().unwrap().player.is_paused()
        } else {
            self.paused
        };
        let staged_path = self.preloaded.take().map(|p| p.path);
        // close the previous stream before opening the new one (exclusive backends like ALSA/WASAPI)
        self.output = None;
        self.output = open_output(self.preferred_device.as_deref(), self.volume);

        if let Some(out) = &self.output {
            if had_loaded {
                if let Some(path) = self.current_path.clone() {
                    if let Some((src, secs)) = decode(&path) {
                        let rg = crate::replaygain::read_from_path(Path::new(&path));
                        let mut wrapped = wrap_source(src, rg, &self.rg_state, &self.eq_state);
                        self.duration = secs;
                        let mut offset = 0.0;
                        if resume_pos > 0.0 {
                            let max = if secs > 0.0 { secs } else { f64::INFINITY };
                            let target = resume_pos.min(max);
                            if rodio::Source::try_seek(&mut wrapped, Duration::from_secs_f64(target)).is_ok() {
                                offset = target;
                            }
                        }
                        self.pos_offset = offset;
                        self.last_pos = offset;
                        // pause before appending so a paused switch emits no samples
                        if was_paused {
                            out.player.pause();
                        }
                        out.player.append(wrapped);
                        if !was_paused {
                            out.player.play();
                        }
                        self.paused = was_paused;
                        self.was_playing = !was_paused;
                        if let Some(next_path) = staged_path {
                            self.stage_track(next_path);
                        }
                    }
                }
            }
        }
        // nothing loaded now although a track was: no device is left, or its file is gone. Hold it as
        // paused, or the tick would read the empty player as the end of the track and skip on
        if had_loaded && self.output.as_ref().is_none_or(|o| o.player.empty()) {
            self.last_pos = resume_pos;
            self.paused = true;
            self.was_playing = false;
            let _ = self.app.emit("state_changed", "paused");
        }
        self.emit_device_changed(force_emit);
    }

    fn play(&mut self, path: String, start: f64) {
        if self.output.is_none() {
            self.output = open_output(self.preferred_device.as_deref(), self.volume);
            self.emit_device_changed(false);
        }
        let Some(out) = &self.output else {
            eprintln!("No audio device");
            // keep the track so choosing or plugging in a device later can recover cleanly
            self.current_path = Some(path);
            self.last_pos = start.max(0.0);
            self.paused = true;
            let _ = self.app.emit("state_changed", "paused");
            return;
        };
        let Some((src, secs)) = decode(&path) else {
            // missing or unreadable: the frontend skips on, instead of stalling in silence
            let _ = self.app.emit("play_failed", &path);
            return;
        };
        let rg = crate::replaygain::read_from_path(Path::new(&path));
        let mut src = wrap_source(src, rg, &self.rg_state, &self.eq_state);
        self.duration = secs;
        let mut offset = 0.0;
        // seek the decoder before it is appended, so no sound from the start comes out first
        if start > 0.0 {
            let max = if secs > 0.0 { secs } else { f64::INFINITY };
            let target = start.min(max);
            if rodio::Source::try_seek(&mut src, Duration::from_secs_f64(target)).is_ok() {
                offset = target;
            }
        }
        // also throws away a staged track
        out.player.clear();
        self.preloaded = None;
        self.current_path = Some(path.clone());
        self.pos_offset = offset;
        self.last_pos = offset;
        self.paused = false;
        out.player.append(src);
        out.player.play();
        let _ = self.app.emit("track_changed", &path);
        let _ = self.app.emit("state_changed", "playing");
    }

    fn preload(&mut self, path: Option<String>) {
        // the staged one may have begun since the tick: then it is the track on now, and the
        // frontend needs to hear it before anything else. Its own next preload arrives once it
        // has, so this one is stale and staging it would be wrong
        if self.announce_switch() {
            return;
        }
        if let Some(old) = self.preloaded.take() {
            old.cancel.store(true, Ordering::SeqCst);
        }
        if let Some(path) = path {
            self.stage_track(path);
        }
    }

    fn pause(&mut self) {
        self.paused = true;
        if let Some(out) = &self.output {
            out.player.pause();
        }
        let _ = self.app.emit("state_changed", "paused");
    }

    fn stop(&mut self) {
        if let Some(old) = self.preloaded.take() {
            old.cancel.store(true, Ordering::SeqCst);
        }
        if let Some(out) = &self.output {
            out.player.clear();
        }
        self.current_path = None;
        self.duration = 0.0;
        self.pos_offset = 0.0;
        self.last_pos = 0.0;
        self.paused = false;
        self.was_playing = false;
    }

    fn resume(&mut self) {
        // an empty player with a track still set is one held while no device was open
        if self.output.as_ref().is_none_or(|o| o.player.empty()) {
            if let Some(path) = self.current_path.clone() {
                self.play(path, self.last_pos);
                return;
            }
        }
        if self.output.is_none() {
            self.output = open_output(self.preferred_device.as_deref(), self.volume);
            self.emit_device_changed(false);
        }
        if let Some(out) = &self.output {
            self.paused = false;
            out.player.play();
            let _ = self.app.emit("state_changed", "playing");
        }
    }

    fn seek(&mut self, secs: f64) {
        let max = if self.duration > 0.0 {
            self.duration
        } else {
            f64::INFINITY
        };
        let target = secs.clamp(0.0, max);
        if let Some(out) = &self.output {
            // only the source on now moves; a staged one still starts from its beginning
            if out.player.try_seek(Duration::from_secs_f64(target)).is_ok() {
                // rodio's TrackPosition now reports from `target`, so drop any pre-append offset
                self.pos_offset = 0.0;
                self.last_pos = target;
            }
        } else {
            self.last_pos = target;
        }
    }

    fn set_volume(&mut self, v: f32) {
        self.volume = v.clamp(0.0, 1.0);
        if let Some(out) = &self.output {
            out.player.set_volume(self.volume);
        }
    }

    fn set_device(&mut self, id: Option<String>) {
        let normalized = id.filter(|s| !s.is_empty());
        let already_on_choice = self.preferred_device == normalized
            && self
                .output
                .as_ref()
                .is_some_and(|o| !o.fallback && !o.stream_error.load(Ordering::SeqCst));
        self.preferred_device = normalized;
        if !already_on_choice {
            self.reopen(true);
        }
    }

    fn tick(&mut self, already_switched: bool) {
        if self.error_cooldown_ticks > 0 {
            self.error_cooldown_ticks -= 1;
        }
        let stream_failed = self.error_cooldown_ticks == 0
            && self
                .output
                .as_ref()
                .is_some_and(|o| o.stream_error.load(Ordering::SeqCst));
        let should_check = stream_failed || {
            self.device_check_ticks += 1;
            if self.device_check_ticks >= DEVICE_CHECK_TICKS {
                self.device_check_ticks = 0;
                self.preferred_device.is_some() || self.output.is_none()
            } else {
                false
            }
        };
        if should_check {
            let devices = list_devices();
            if let Some(out) = &mut self.output {
                out.refused &= devices.iter().any(|d| Some(&d.id) == self.preferred_device.as_ref());
            }
            let refused = self.output.as_ref().is_some_and(|o| o.refused);
            let active = self.output.as_ref().and_then(|o| o.active_id.as_deref());
            let fallback = self
                .output
                .as_ref()
                .map_or(self.preferred_device.is_some(), |o| o.fallback);
            if needs_reopen(
                self.preferred_device.as_deref(),
                active,
                fallback,
                refused,
                stream_failed,
                &devices,
            ) {
                if stream_failed {
                    self.error_cooldown_ticks = ERROR_RETRY_COOLDOWN_TICKS;
                }
                self.reopen(false);
            }
        }

        let switched = already_switched || self.announce_switch();
        let (empty, is_paused) = match &self.output {
            Some(out) => (out.player.empty(), out.player.is_paused()),
            None => (true, true),
        };
        let playing = !empty && !is_paused;
        // the position still belongs to the track that just ended, so let the next tick report it
        if !empty && !switched {
            let pos = self.current_pos();
            self.last_pos = pos;
            let _ = self.app.emit("position", (pos, self.duration));
        }
        if self.was_playing && empty {
            let ended = self.current_path.take();
            self.pos_offset = 0.0;
            self.last_pos = 0.0;
            self.paused = false;
            let _ = self.app.emit("track_ended", ended);
        }
        self.was_playing = playing;
    }
}

/// Starts the audio thread and returns the channel for sending it [`Cmd`]s.
///
/// The thread tries to open the default output device and then loops: it waits up to 100 ms for a
/// command, handles it, and runs a tick that reports position, notices track endings or gapless
/// hand-overs, and recovers from device changes (see the [module docs](self)). It exits when
/// every [`Sender`] is dropped.
///
/// If no output device is available at launch, the thread stays alive and tries again on
/// [`Cmd::Play`], [`Cmd::Resume`], [`Cmd::SetDevice`], or when a device appears later.
pub fn spawn(app: AppHandle, eq_state: Arc<EqState>, rg_state: Arc<ReplayGainState>) -> Sender<Cmd> {
    let (tx, rx) = mpsc::channel::<Cmd>();
    std::thread::spawn(move || {
        let mut engine = Engine::new(app, eq_state, rg_state);
        loop {
            let cmd = rx.recv_timeout(Duration::from_millis(100));
            // a staged track that already began is the one playing now, so report it before the
            // command changes anything: the frontend may be about to move the queue under it.
            // Stop means another engine is taking over, so drop any staged switch quietly.
            let switched = if matches!(cmd, Ok(Cmd::Stop)) {
                false
            } else {
                engine.announce_switch()
            };
            match cmd {
                Ok(Cmd::Play(path, start)) => engine.play(path, start),
                Ok(Cmd::Preload(path)) => engine.preload(path),
                Ok(Cmd::Pause) => engine.pause(),
                Ok(Cmd::Resume) => engine.resume(),
                Ok(Cmd::Stop) => engine.stop(),
                Ok(Cmd::Seek(s)) => engine.seek(s),
                Ok(Cmd::Volume(v)) => engine.set_volume(v),
                Ok(Cmd::SetDevice(id)) => engine.set_device(id),
                Err(mpsc::RecvTimeoutError::Disconnected) => return,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
            engine.tick(switched);
        }
    });
    tx
}

#[cfg(test)]
mod tests {
    use super::*;
    use rodio::buffer::SamplesBuffer;
    use rodio::math::nz;
    use rodio::Source;

    fn staged(cancel: bool) -> (Staged<SamplesBuffer>, Arc<AtomicBool>, Arc<AtomicBool>) {
        let cancel_flag = Arc::new(AtomicBool::new(cancel));
        let started = Arc::new(AtomicBool::new(false));
        (
            Staged {
                inner: SamplesBuffer::new(nz!(1), nz!(48000), vec![0.5; 8]),
                cancel: Arc::clone(&cancel_flag),
                started: Arc::clone(&started),
            },
            cancel_flag,
            started,
        )
    }

    fn dev(id: &str, name: &str, default: bool) -> AudioDevice {
        AudioDevice {
            id: id.into(),
            name: name.into(),
            default,
        }
    }

    #[test]
    fn staged_source_plays_and_reports_the_switch() {
        let (mut src, _, started) = staged(false);
        assert!(!started.load(Ordering::SeqCst));
        assert_eq!(src.next(), Some(0.5));
        // the tick takes this as "the next track is on"
        assert!(started.load(Ordering::SeqCst));
        assert_eq!(src.next(), Some(0.5));
    }

    #[test]
    fn cancelled_source_ends_at_once_without_being_announced() {
        let (mut src, _, started) = staged(true);
        // the player moves on, so the usual track_ended path runs
        assert_eq!(src.next(), None);
        // and it is never mistaken for a gapless switch
        assert!(!started.load(Ordering::SeqCst));
    }

    // a cancel that lands a moment after the hand-over must not cut the playing track short
    #[test]
    fn a_late_cancel_leaves_a_started_source_alone() {
        let (mut src, cancel, started) = staged(false);
        assert_eq!(src.next(), Some(0.5));
        // the queue moved on, but this one is already playing
        cancel.store(true, Ordering::SeqCst);
        assert!(started.load(Ordering::SeqCst));
        assert_eq!(src.next(), Some(0.5));
    }

    #[test]
    fn staged_source_keeps_the_track_length() {
        let (src, _, _) = staged(false);
        assert!(src.total_duration().is_some());
    }

    #[test]
    fn device_fallback_and_reopen_logic() {
        let both = vec![dev("alsa:default", "Built-in", true), dev("alsa:usb", "USB DAC", false)];
        let only_default = vec![dev("alsa:default", "Built-in", true)];
        let none: Vec<AudioDevice> = vec![];

        // choosing system default follows default, or reports unavailable when empty
        assert_eq!(resolve_device_target(None, &both), DeviceTarget::SystemDefault);
        assert_eq!(resolve_device_target(None, &none), DeviceTarget::Unavailable);

        // choosing an available device selects it; unplugging it falls back to default
        assert_eq!(resolve_device_target(Some("alsa:usb"), &both), DeviceTarget::Preferred("alsa:usb".into()));
        assert_eq!(resolve_device_target(Some("alsa:usb"), &only_default), DeviceTarget::FallbackToDefault);
        assert_eq!(resolve_device_target(Some("alsa:usb"), &none), DeviceTarget::Unavailable);

        // while healthy on preferred device, no reopen needed
        assert!(!needs_reopen(Some("alsa:usb"), Some("alsa:usb"), false, false, false, &both));
        // stream error always triggers reopen
        assert!(needs_reopen(Some("alsa:usb"), Some("alsa:usb"), false, false, true, &both));
        // preferred device disappeared -> reopen to fall back to default
        assert!(needs_reopen(Some("alsa:usb"), Some("alsa:usb"), false, false, false, &only_default));
        // already on fallback while preferred is still away -> stay put
        assert!(!needs_reopen(Some("alsa:usb"), Some("alsa:default"), true, false, false, &only_default));
        // preferred device came back while on fallback -> reopen to return to it
        assert!(needs_reopen(Some("alsa:usb"), Some("alsa:default"), true, false, false, &both));
        // listed but it would not open -> keep the fallback playing
        assert!(!needs_reopen(Some("alsa:usb"), Some("alsa:default"), true, true, false, &both));
        // started with no device -> reopen once any device appears
        assert!(!needs_reopen(None, None, false, false, false, &none));
        assert!(needs_reopen(None, None, false, false, false, &only_default));

        // fallback state keeps the user's preferred choice while reporting active + fallback
        let fb = device_changed_state(Some("alsa:usb"), Some("alsa:default"), false);
        assert_eq!(fb.preferred.as_deref(), Some("alsa:usb"));
        assert_eq!(fb.active.as_deref(), Some("alsa:default"));
        assert!(fb.fallback);

        let recovered = device_changed_state(Some("alsa:usb"), Some("alsa:usb"), true);
        assert_eq!(recovered.preferred.as_deref(), Some("alsa:usb"));
        assert_eq!(recovered.active.as_deref(), Some("alsa:usb"));
        assert!(!recovered.fallback);
    }

    // the point of all this: two real files, decoded, and the player runs from one into the next
    // with no silence between. Plain 16-bit WAVs, so no audio device and no extra crate feature
    #[test]
    fn a_decoded_pair_hands_over_with_no_silence() {
        // a tone at around full scale, so a zero sample can only come from a gap in the output
        fn wav(path: &std::path::Path, hz: f64) {
            const RATE: u32 = 48_000;
            // 50 ms of samples
            let samples: Vec<i16> = (0..RATE / 20)
                .map(|i| ((i as f64 / RATE as f64 * hz * std::f64::consts::TAU).sin() * 30_000.0) as i16)
                .collect();
            let data: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
            let mut out = Vec::new();
            out.extend(b"RIFF");
            out.extend((36 + data.len() as u32).to_le_bytes());
            out.extend(b"WAVEfmt ");
            // fmt chunk size
            out.extend(16u32.to_le_bytes());
            // PCM
            out.extend(1u16.to_le_bytes());
            // mono
            out.extend(1u16.to_le_bytes());
            out.extend(RATE.to_le_bytes());
            // bytes per second
            out.extend((RATE * 2).to_le_bytes());
            // block align
            out.extend(2u16.to_le_bytes());
            // bits per sample
            out.extend(16u16.to_le_bytes());
            out.extend(b"data");
            out.extend((data.len() as u32).to_le_bytes());
            out.extend(data);
            std::fs::write(path, out).unwrap();
        }
        let dir = std::env::temp_dir().join("plinth_gapless_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        wav(&dir.join("a.wav"), 440.0);
        wav(&dir.join("b.wav"), 660.0);

        let (first, secs_a) = decode(dir.join("a.wav").to_str().unwrap()).unwrap();
        let (inner, secs_b) = decode(dir.join("b.wav").to_str().unwrap()).unwrap();
        assert!((secs_a - 0.05).abs() < 0.01 && (secs_b - 0.05).abs() < 0.01, "durations {secs_a} {secs_b}");

        // exactly what the thread does: the first file, then the next staged behind it, both wrapped
        // with ReplayGain and the live equalizer active
        let eq_state = Arc::new(EqState::new());
        let mut gains = [0.0_f32; crate::eq::BAND_COUNT];
        gains[4] = 3.0;
        eq_state.update(crate::eq::EqParams::from_input(true, -3.0, &gains).unwrap());
        let rg_state = Arc::new(ReplayGainState::new());
        rg_state.update(
            crate::replaygain::ReplayGainParams::from_input(crate::replaygain::ReplayGainMode::Track, 0.0).unwrap(),
        );
        let rg_a = ReplayGain { track_gain: Some(-3.0), track_peak: Some(1.0), ..Default::default() };
        let rg_b = ReplayGain { track_gain: Some(-6.0), track_peak: Some(1.0), ..Default::default() };

        let (tx, mut out) = rodio::queue::queue(false);
        tx.append(wrap_source(first, rg_a, &rg_state, &eq_state));
        let started = Arc::new(AtomicBool::new(false));
        tx.append(Staged {
            inner: wrap_source(inner, rg_b, &rg_state, &eq_state),
            cancel: Arc::new(AtomicBool::new(false)),
            started: Arc::clone(&started),
        });

        let samples: Vec<f32> = out.by_ref().collect();
        assert!(started.load(Ordering::SeqCst), "the tick should see the hand-over");
        assert!(samples.len() > 4000, "both files should play: {} samples", samples.len());
        assert!(samples.iter().all(|s| s.is_finite()), "wrapped gapless output must be finite");
        // a gap would show up as a run of silence where one file ends and the next begins
        let longest_silence = samples.split(|s| *s != 0.0).map(<[f32]>::len).max().unwrap_or(0);
        assert!(longest_silence < 100, "a gap of {longest_silence} silent samples at the join");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn decodes_alac_and_aiff_fixtures() {
        let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures");
        for name in ["tone.m4a", "tone.aiff"] {
            let path = fixtures.join(name);
            let (src, secs) = decode(path.to_str().unwrap())
                .unwrap_or_else(|| panic!("failed to decode {name}"));
            assert!((secs - 0.05).abs() < 0.02, "{name} duration {secs}");
            assert_eq!(src.sample_rate().get(), 44_100, "{name} sample rate");
            let samples: Vec<f32> = src.collect();
            assert!(samples.len() >= 2000, "{name} yielded {} samples", samples.len());
            let peak = samples.iter().map(|s| s.abs()).fold(0.0_f32, f32::max);
            // ffmpeg's lavfi sine generator outputs at 0.125 (-18 dBFS) by default
            assert!(peak > 0.1, "{name} decoded to silence (peak {peak})");
        }
    }
}
