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
//! [`Cmd::Preload`] (`fade_secs == 0.0`): it is decoded and appended behind the current one, so
//! rodio runs straight from one into the other with no silence. A staged track is wrapped in
//! [`Staged`] so it can be cancelled before it plays, and so the thread can tell when the hand-over
//! happened.
//!
//! When `fade_secs > 0.0` (and both tracks have known lengths), the staged track waits decoded off
//! the player until `fade_secs` remain on the current track. At that point the current player
//! becomes the outgoing player on the shared mixer, fading out per sample via [`Fade`], while a new
//! player starts the incoming track fading in on an equal-power curve. A [`SoftLimiter`] on the
//! mixer output keeps summed peaks below `1.0` during the overlap and is a bit-identical
//! passthrough otherwise.
//!
//! The output is open only while it is needed: an open one plays silence, costs power and keeps the
//! computer from going to sleep. It opens with the first track and closes after [`IDLE_CLOSE`] without
//! sound; a paused track is kept and goes on at the same place.
//!
//! Every decoded source is wrapped in a per-track [`GainSource`] (ReplayGain) and the live
//! [`EqSource`] (10-band equalizer) before it reaches [`Fade`] and the player.
use crate::eq::{EqSource, EqState};
use crate::replaygain::{GainSource, ReplayGain, ReplayGainState};
use rodio::cpal::traits::{DeviceTrait, HostTrait};
use std::collections::HashSet;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

/// Maximum crossfade length accepted from the frontend, in seconds.
pub const MAX_CROSSFADE_SECS: f64 = 12.0;

/// Below this remaining duration a fade is too brief to be useful; hand over cleanly instead.
const MIN_FADE_SECS: f64 = 0.05;

/// Linear passthrough ceiling of [`soft_limit`]; peaks above this bend smoothly toward `1.0`.
const SOFT_LIMIT_KNEE: f32 = 0.90;

/// How many 100 ms ticks between periodic device-list checks (~2 seconds) when a specific device
/// is preferred or no output device is currently open.
const DEVICE_CHECK_TICKS: u32 = 20;

/// Cooldown ticks (~1 second) after a stream error reopen so a broken driver cannot busy-loop.
const ERROR_RETRY_COOLDOWN_TICKS: u32 = 10;

/// How long the output stays open with nothing playing. A short pause then goes on at once.
const IDLE_CLOSE: Duration = Duration::from_secs(30);

/// `true` once nothing has played for [`IDLE_CLOSE`]. `since` keeps when the silence began.
fn idle_too_long(since: &mut Option<Instant>, busy: bool, now: Instant) -> bool {
    if busy {
        *since = None;
        return false;
    }
    now.duration_since(*since.get_or_insert(now)) >= IDLE_CLOSE
}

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
    /// Stage this file to start at the end of the current track, replacing any earlier staged one.
    /// `fade_secs <= 0.0` stages it gaplessly; `fade_secs > 0.0` stages a crossfade of up to that
    /// many seconds. `None` only cancels the staged track. Ignored when nothing is playing.
    Preload(Option<String>, f64),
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

/// A decoded source wrapped with per-track ReplayGain and the shared live equalizer.
type Wrapped = EqSource<GainSource<Decoded>>;

/// Wraps a decoded source with its per-track ReplayGain and the shared live equalizer.
fn wrap_source(
    src: Decoded,
    rg: ReplayGain,
    rg_state: &Arc<ReplayGainState>,
    eq_state: &Arc<EqState>,
) -> Wrapped {
    EqSource::new(GainSource::new(src, rg, Arc::clone(rg_state)), Arc::clone(eq_state))
}

/// Computes the effective crossfade length in seconds for transitioning from a track of
/// `current_secs` to one of `next_secs`.
///
/// Returns `0.0` (gapless) when crossfade is off or either track has unknown length (`0.0`).
/// Short tracks cap the fade to at most half of either track's length so fade-in and fade-out
/// never overlap and each track plays at least half its length before fading out.
pub fn effective_fade_secs(requested: f64, current_secs: f64, next_secs: f64) -> f64 {
    if !requested.is_finite() || requested <= 0.0 {
        return 0.0;
    }
    if !current_secs.is_finite()
        || current_secs <= 0.0
        || !next_secs.is_finite()
        || next_secs <= 0.0
    {
        return 0.0;
    }
    requested.min(current_secs * 0.5).min(next_secs * 0.5)
}

/// Equal-power fade-in gain at `frame` of `total_frames`: `sin(pi/2 * t)`.
#[inline]
pub fn equal_power_in(frame: u64, total_frames: u64) -> f32 {
    if total_frames == 0 || frame >= total_frames {
        return 1.0;
    }
    let t = frame as f64 / total_frames as f64;
    (std::f64::consts::FRAC_PI_2 * t).sin() as f32
}

/// Equal-power fade-out gain at `frame` of `total_frames`: `cos(pi/2 * t)`.
#[inline]
pub fn equal_power_out(frame: u64, total_frames: u64) -> f32 {
    if total_frames == 0 || frame >= total_frames {
        return 0.0;
    }
    let t = frame as f64 / total_frames as f64;
    (std::f64::consts::FRAC_PI_2 * t).cos() as f32
}

/// Smooth soft-knee peak limiter used while two crossfading tracks sum on the mixer.
///
/// Untouched up to [`SOFT_LIMIT_KNEE`]; above that a `tanh` knee keeps peaks strictly below `1.0`
/// even when two full-scale tracks sum to `sqrt(2)` at the midpoint.
#[inline]
pub fn soft_limit(sample: f32) -> f32 {
    let abs = sample.abs();
    if !(abs > SOFT_LIMIT_KNEE) {
        return sample;
    }
    let headroom = 1.0 - SOFT_LIMIT_KNEE;
    sample.signum() * (SOFT_LIMIT_KNEE + headroom * ((abs - SOFT_LIMIT_KNEE) / headroom).tanh())
}

/// Mixer-output wrapper that applies [`soft_limit`] only while `active` is set (during a crossfade)
/// and passes samples through bit-identically otherwise.
struct SoftLimiter<S> {
    inner: S,
    active: Arc<AtomicBool>,
}

impl<S: Iterator<Item = rodio::Sample>> Iterator for SoftLimiter<S> {
    type Item = rodio::Sample;

    #[inline]
    fn next(&mut self) -> Option<Self::Item> {
        let sample = self.inner.next()?;
        if self.active.load(Ordering::Relaxed) {
            Some(soft_limit(sample))
        } else {
            Some(sample)
        }
    }
}

impl<S: rodio::Source> rodio::Source for SoftLimiter<S> {
    #[inline]
    fn current_span_len(&self) -> Option<usize> {
        self.inner.current_span_len()
    }

    #[inline]
    fn channels(&self) -> rodio::ChannelCount {
        self.inner.channels()
    }

    #[inline]
    fn sample_rate(&self) -> rodio::SampleRate {
        self.inner.sample_rate()
    }

    #[inline]
    fn total_duration(&self) -> Option<Duration> {
        self.inner.total_duration()
    }

    fn try_seek(&mut self, pos: Duration) -> Result<(), rodio::source::SeekError> {
        self.inner.try_seek(pos)
    }
}

/// Lock-free control flags shared between [`Engine`] and a [`Fade`] source on the audio callback.
struct FadeControl {
    /// Set to silence and end the source on the very next sample.
    cancelled: AtomicBool,
    /// Set on seek to jump any in-progress fade-in straight to unity gain.
    finish_in: AtomicBool,
    /// Non-zero once a fade-out has been triggered; stores the fade length in microseconds.
    fade_out_us: AtomicU64,
}

impl FadeControl {
    fn new() -> Self {
        Self {
            cancelled: AtomicBool::new(false),
            finish_in: AtomicBool::new(false),
            fade_out_us: AtomicU64::new(0),
        }
    }

    fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
    }

    fn finish_fade_in(&self) {
        self.finish_in.store(true, Ordering::Release);
    }

    fn start_fade_out(&self, secs: f64) {
        if !secs.is_finite() || secs <= 0.0 {
            self.cancel();
            return;
        }
        let us = (secs * 1_000_000.0).round() as u64;
        self.fade_out_us.store(us.max(1), Ordering::Release);
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum FadeMode {
    Pass,
    FadeIn {
        frame: u64,
        total_frames: u64,
    },
    FadeOut {
        frame: u64,
        total_frames: u64,
        start_gain: f32,
    },
    Done,
}

/// Per-sample equal-power fade wrapper driven by [`FadeControl`].
///
/// Advances by audio frames rather than wall clock, so pausing the player freezes the fade at the
/// exact sample and resuming continues seamlessly. When idle (`Pass`), samples pass through
/// bit-identical.
struct Fade<S> {
    inner: S,
    control: Arc<FadeControl>,
    mode: FadeMode,
    channels: usize,
    sample_rate: u32,
    chan_idx: usize,
    frame_gain: f32,
}

impl<S: rodio::Source> Fade<S> {
    fn pass(inner: S, control: Arc<FadeControl>) -> Self {
        let sample_rate = inner.sample_rate().get();
        let channels = (inner.channels().get() as usize).max(1);
        Self {
            inner,
            control,
            mode: FadeMode::Pass,
            channels,
            sample_rate,
            chan_idx: 0,
            frame_gain: 1.0,
        }
    }

    fn fade_in(inner: S, secs: f64, control: Arc<FadeControl>) -> Self {
        let sample_rate = inner.sample_rate().get();
        let channels = (inner.channels().get() as usize).max(1);
        let mode = if secs.is_finite() && secs > 0.0 {
            let total_frames = ((secs * sample_rate as f64).round() as u64).max(1);
            FadeMode::FadeIn {
                frame: 0,
                total_frames,
            }
        } else {
            FadeMode::Pass
        };
        Self {
            inner,
            control,
            mode,
            channels,
            sample_rate,
            chan_idx: 0,
            frame_gain: 1.0,
        }
    }
}

impl<S: rodio::Source> Iterator for Fade<S> {
    type Item = rodio::Sample;

    #[inline]
    fn next(&mut self) -> Option<Self::Item> {
        if self.mode == FadeMode::Done || self.control.cancelled.load(Ordering::Acquire) {
            self.mode = FadeMode::Done;
            return None;
        }
        if self.chan_idx == 0 {
            self.sample_rate = self.inner.sample_rate().get();
            self.channels = (self.inner.channels().get() as usize).max(1);

            if !matches!(self.mode, FadeMode::FadeOut { .. }) {
                let out_us = self.control.fade_out_us.load(Ordering::Acquire);
                if out_us > 0 {
                    let secs = out_us as f64 / 1_000_000.0;
                    let total_frames = ((secs * self.sample_rate as f64).round() as u64).max(1);
                    let start_gain = match self.mode {
                        FadeMode::FadeIn { frame, total_frames: in_total } => {
                            equal_power_in(frame, in_total)
                        }
                        _ => 1.0,
                    };
                    self.mode = FadeMode::FadeOut {
                        frame: 0,
                        total_frames,
                        start_gain,
                    };
                }
            }

            if matches!(self.mode, FadeMode::FadeIn { .. })
                && self.control.finish_in.load(Ordering::Acquire)
            {
                self.mode = FadeMode::Pass;
            }

            match &mut self.mode {
                FadeMode::Pass => {
                    self.frame_gain = 1.0;
                }
                FadeMode::FadeIn { frame, total_frames } => {
                    if *frame >= *total_frames {
                        self.mode = FadeMode::Pass;
                        self.frame_gain = 1.0;
                    } else {
                        self.frame_gain = equal_power_in(*frame, *total_frames);
                        *frame += 1;
                    }
                }
                FadeMode::FadeOut { frame, total_frames, start_gain } => {
                    if *frame >= *total_frames {
                        self.mode = FadeMode::Done;
                        return None;
                    }
                    self.frame_gain = *start_gain * equal_power_out(*frame, *total_frames);
                    *frame += 1;
                }
                FadeMode::Done => return None,
            }
        }

        let sample = self.inner.next()?;
        self.chan_idx += 1;
        if self.chan_idx >= self.channels {
            self.chan_idx = 0;
        }
        if self.mode == FadeMode::Pass && self.frame_gain == 1.0 {
            Some(sample)
        } else {
            Some(sample * self.frame_gain)
        }
    }

    #[inline]
    fn size_hint(&self) -> (usize, Option<usize>) {
        self.inner.size_hint()
    }
}

impl<S: rodio::Source> rodio::Source for Fade<S> {
    #[inline]
    fn current_span_len(&self) -> Option<usize> {
        self.inner.current_span_len()
    }

    #[inline]
    fn channels(&self) -> rodio::ChannelCount {
        self.inner.channels()
    }

    #[inline]
    fn sample_rate(&self) -> rodio::SampleRate {
        self.inner.sample_rate()
    }

    #[inline]
    fn total_duration(&self) -> Option<Duration> {
        self.inner.total_duration()
    }

    fn try_seek(&mut self, pos: Duration) -> Result<(), rodio::source::SeekError> {
        self.chan_idx = 0;
        if matches!(self.mode, FadeMode::FadeIn { .. }) {
            self.mode = FadeMode::Pass;
            self.frame_gain = 1.0;
        }
        self.inner.try_seek(pos)
    }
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

/// The audio thread's record of the staged next track: either appended directly behind the
/// current one for sample-exact gapless hand-over, or held decoded until the crossfade window.
enum Preloaded {
    Gapless {
        /// The staged file, sent with `track_changed` when it starts.
        path: String,
        /// Its length in seconds, which becomes the reported duration once it starts.
        secs: f64,
        /// Shared with the [`Staged`] source; set to cancel it.
        cancel: Arc<AtomicBool>,
        /// Shared with the [`Staged`] source; set once it starts playing.
        started: Arc<AtomicBool>,
        /// Control handle for the staged track's [`Fade`], adopted once it becomes current.
        fade: Arc<FadeControl>,
        /// Visualizer gate for the staged track's [`EqSource`], adopted once it becomes current.
        spectrum: Arc<AtomicBool>,
    },
    Crossfade {
        path: String,
        secs: f64,
        /// The originally requested fade length, preserved if the device reopens before the fade.
        requested_fade: f64,
        /// Effective fade length capped to half of both tracks' durations.
        fade_secs: f64,
        source: Wrapped,
        spectrum: Arc<AtomicBool>,
    },
}

/// A fading-out track playing on its own [`rodio::Player`] beside the incoming track.
struct Outgoing {
    player: Arc<rodio::Player>,
    fade: Arc<FadeControl>,
}

/// Puts a fresh player in `player`'s place and returns the old one. Call `stop` on it to end its
/// sound: dropping it is not enough while a [`start_seek`] still holds it.
///
/// A new track never goes onto a cleared player: rodio counts the sources to skip, and one that ends
/// by itself while `clear` waits leaves that count standing, so the new track would be skipped.
fn swap_player(player: &mut Arc<rodio::Player>, mixer: &rodio::mixer::Mixer, volume: f32) -> Arc<rodio::Player> {
    let fresh = rodio::Player::connect_new(mixer);
    fresh.set_volume(volume);
    std::mem::replace(player, Arc::new(fresh))
}

/// How long a seek may hold up the audio thread. Long enough for a working output, so that seeks stay
/// in order.
const SEEK_WAIT: Duration = Duration::from_millis(250);

/// Seeks beside the audio thread: rodio waits without limit until the output takes the seek, and an
/// output can stand still, for example while a laptop's lid is closed. Receives `true` once it is done.
///
/// shortcut: if the output is closed before it takes the seek, this small thread stays until the app
/// quits. Replace it if rodio gets a seek that does not wait.
fn start_seek(player: &Arc<rodio::Player>, to: Duration) -> mpsc::Receiver<bool> {
    let (tx, rx) = mpsc::channel();
    let player = Arc::clone(player);
    std::thread::spawn(move || {
        let _ = tx.send(player.try_seek(to).is_ok());
    });
    rx
}

/// An open OS audio sink and the [`rodio::Player`]s attached to its mixer.
struct AudioOutput {
    /// Kept alive for the lifetime of playback; dropping stops the OS stream.
    _sink: rodio::MixerDeviceSink,
    /// Shared mixer feeding `_sink` through [`SoftLimiter`].
    mixer: rodio::mixer::Mixer,
    /// Enables [`SoftLimiter`] only while an outgoing crossfade track is playing.
    fading: Arc<AtomicBool>,
    player: Arc<rodio::Player>,
    outgoing: Option<Outgoing>,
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
    let cfg = sink.config();
    let (mixer, mix_out) = rodio::mixer::mixer(cfg.channel_count(), cfg.sample_rate());
    // Keep the inner mixer attached to the OS sink across player swaps.
    mixer.add(rodio::source::Zero::new(cfg.channel_count(), cfg.sample_rate()));
    let fading = Arc::new(AtomicBool::new(false));
    sink.mixer().add(SoftLimiter {
        inner: mix_out,
        active: Arc::clone(&fading),
    });
    let player = Arc::new(rodio::Player::connect_new(&mixer));
    player.set_volume(volume);
    Some(AudioOutput {
        _sink: sink,
        mixer,
        fading,
        player,
        outgoing: None,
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
    /// The output is closed because nothing plays, not because there is no device.
    asleep: bool,
    idle_since: Option<Instant>,
    /// The track that was staged when the output closed, with its fade length.
    held_next: Option<(String, f64)>,
    preferred_device: Option<String>,
    current_path: Option<String>,
    current_fade: Option<Arc<FadeControl>>,
    current_spectrum: Option<Arc<AtomicBool>>,
    duration: f64,
    pos_offset: f64,
    last_pos: f64,
    /// A seek that the output has not taken yet, and its target.
    seeking: Option<(f64, mpsc::Receiver<bool>)>,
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
        Self {
            app,
            eq_state,
            rg_state,
            output: None,
            asleep: true,
            idle_since: None,
            held_next: None,
            preferred_device: None,
            current_path: None,
            current_fade: None,
            current_spectrum: None,
            duration: 0.0,
            pos_offset: 0.0,
            last_pos: 0.0,
            seeking: None,
            paused: false,
            was_playing: false,
            volume: 1.0,
            preloaded: None,
            device_check_ticks: 0,
            error_cooldown_ticks: 0,
            last_device_event: Some(device_changed_state(None, None, false)),
        }
    }

    fn stop_outgoing(&mut self) {
        if let Some(out) = &mut self.output {
            if let Some(og) = out.outgoing.take() {
                og.fade.cancel();
                og.player.stop();
            }
            out.fading.store(false, Ordering::Relaxed);
        }
    }

    fn cancel_preloaded(&mut self) {
        if let Some(Preloaded::Gapless { cancel, .. }) = self.preloaded.take() {
            cancel.store(true, Ordering::SeqCst);
        }
    }

    /// Takes the staged track away from the player, to stage it again later.
    fn unstage(&mut self) -> Option<(String, f64)> {
        match self.preloaded.take()? {
            Preloaded::Gapless { path, .. } => Some((path, 0.0)),
            Preloaded::Crossfade { path, requested_fade, .. } => Some((path, requested_fade)),
        }
    }

    /// Closes the output and keeps a paused track, its place and the staged one for [`Engine::reopen`].
    fn sleep(&mut self) {
        self.last_pos = self.current_pos();
        self.held_next = self.unstage();
        self.seeking = None;
        self.current_fade = None;
        self.current_spectrum = None;
        self.output = None;
        self.asleep = true;
        self.was_playing = false;
        // an output that opens again without playing gets a whole new count
        self.idle_since = None;
    }

    fn current_pos(&self) -> f64 {
        let Some(out) = &self.output else {
            return self.last_pos;
        };
        if out.player.empty() {
            return self.last_pos;
        }
        if let Some((target, _)) = &self.seeking {
            return *target;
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

    /// Checks whether the player moved on to a gapless staged track by itself and announces it.
    fn announce_switch(&mut self) -> bool {
        let ready = matches!(
            &self.preloaded,
            Some(Preloaded::Gapless { started, .. }) if started.load(Ordering::SeqCst)
        );
        if !ready {
            return false;
        }
        let Some(Preloaded::Gapless { path, secs, fade, spectrum, .. }) = self.preloaded.take() else {
            return false;
        };
        self.current_path = Some(path.clone());
        self.current_fade = Some(fade);
        self.current_spectrum = Some(spectrum);
        self.duration = secs;
        self.pos_offset = 0.0;
        self.last_pos = 0.0;
        self.seeking = None;
        let _ = self.app.emit("track_changed", &path);
        true
    }

    fn stage_track(&mut self, path: String, fade_secs: f64) {
        let Some(out) = &self.output else {
            return;
        };
        if out.player.empty() {
            return;
        }
        if let Some((inner, secs)) = decode(&path) {
            let rg = crate::replaygain::read_from_path(Path::new(&path));
            let spectrum = Arc::new(AtomicBool::new(true));
            let wrapped = wrap_source(inner, rg, &self.rg_state, &self.eq_state)
                .with_spectrum_gate(Arc::clone(&spectrum));
            let eff = effective_fade_secs(fade_secs, self.duration, secs);
            if eff > 0.0 {
                self.preloaded = Some(Preloaded::Crossfade {
                    path,
                    secs,
                    requested_fade: fade_secs,
                    fade_secs: eff,
                    source: wrapped,
                    spectrum,
                });
            } else {
                let cancel = Arc::new(AtomicBool::new(false));
                let started = Arc::new(AtomicBool::new(false));
                let fade = Arc::new(FadeControl::new());
                out.player.append(Staged {
                    inner: Fade::pass(wrapped, Arc::clone(&fade)),
                    cancel: Arc::clone(&cancel),
                    started: Arc::clone(&started),
                });
                self.preloaded = Some(Preloaded::Gapless {
                    path,
                    secs,
                    cancel,
                    started,
                    fade,
                    spectrum,
                });
            }
        }
    }

    /// Starts the staged crossfade track on a fresh player and begins fading out the current one.
    fn begin_crossfade(&mut self, actual_fade: f64) {
        let Some(Preloaded::Crossfade { path, secs, source, spectrum, .. }) = self.preloaded.take() else {
            return;
        };
        let Some(out) = &mut self.output else {
            return;
        };
        if let Some(og) = out.outgoing.take() {
            og.fade.cancel();
            og.player.stop();
        }
        if let Some(old_spec) = self.current_spectrum.take() {
            old_spec.store(false, Ordering::Relaxed);
        }

        let fade_active = actual_fade >= MIN_FADE_SECS && !out.player.empty();
        let new_fade = Arc::new(FadeControl::new());

        let old_fade = self.current_fade.take();
        let old_player = swap_player(&mut out.player, &out.mixer, self.volume);
        match old_fade {
            Some(old_fade) if fade_active => {
                old_fade.start_fade_out(actual_fade);
                out.outgoing = Some(Outgoing {
                    player: old_player,
                    fade: old_fade,
                });
                out.fading.store(true, Ordering::Release);
                out.player.append(Fade::fade_in(source, actual_fade, Arc::clone(&new_fade)));
            }
            old_fade => {
                if let Some(old_fade) = old_fade {
                    old_fade.cancel();
                }
                old_player.stop();
                out.fading.store(false, Ordering::Relaxed);
                out.player.append(Fade::pass(source, Arc::clone(&new_fade)));
            }
        }

        self.current_path = Some(path.clone());
        self.current_fade = Some(new_fade);
        self.current_spectrum = Some(spectrum);
        self.duration = secs;
        self.pos_offset = 0.0;
        self.last_pos = 0.0;
        self.seeking = None;
        self.paused = false;
        let _ = self.app.emit("track_changed", &path);
    }

    /// Reopens the output sink for `preferred_device`, preserving the current track, position,
    /// play/pause state and staged track. Any in-progress outgoing crossfade is dropped so the new
    /// song continues cleanly on the reopened device.
    fn reopen(&mut self, force_emit: bool) {
        let held = std::mem::take(&mut self.asleep) && self.current_path.is_some();
        let had_loaded = held || self.output.as_ref().is_some_and(|o| !o.player.empty());
        let resume_pos = self.current_pos();
        self.seeking = None;
        let was_paused = self.output.as_ref().filter(|o| !o.player.empty()).map_or(self.paused, |o| o.player.is_paused());
        let staged_next = self.unstage().or(self.held_next.take());
        self.stop_outgoing();
        if let Some(old_fade) = self.current_fade.take() {
            old_fade.cancel();
        }
        if let Some(old_spec) = self.current_spectrum.take() {
            old_spec.store(false, Ordering::Relaxed);
        }
        // close the previous stream before opening the new one (exclusive backends like ALSA/WASAPI)
        self.output = None;
        self.output = open_output(self.preferred_device.as_deref(), self.volume);

        if let Some(out) = &self.output {
            if had_loaded {
                if let Some(path) = self.current_path.clone() {
                    if let Some((src, secs)) = decode(&path) {
                        let rg = crate::replaygain::read_from_path(Path::new(&path));
                        let spectrum = Arc::new(AtomicBool::new(true));
                        let fade = Arc::new(FadeControl::new());
                        let mut wrapped = wrap_source(src, rg, &self.rg_state, &self.eq_state)
                            .with_spectrum_gate(Arc::clone(&spectrum));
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
                        out.player.append(Fade::pass(wrapped, Arc::clone(&fade)));
                        if !was_paused {
                            out.player.play();
                        }
                        self.current_fade = Some(fade);
                        self.current_spectrum = Some(spectrum);
                        self.paused = was_paused;
                        self.was_playing = !was_paused;
                        if let Some((next_path, fade_secs)) = staged_next {
                            self.stage_track(next_path, fade_secs);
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
        self.stop_outgoing();
        self.asleep = false;
        self.held_next = None;
        if self.output.is_none() {
            self.output = open_output(self.preferred_device.as_deref(), self.volume);
            self.emit_device_changed(false);
        }
        let Some(out) = &mut self.output else {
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
        let spectrum = Arc::new(AtomicBool::new(true));
        let fade = Arc::new(FadeControl::new());
        let mut src = wrap_source(src, rg, &self.rg_state, &self.eq_state)
            .with_spectrum_gate(Arc::clone(&spectrum));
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
        if let Some(old_fade) = self.current_fade.take() {
            old_fade.cancel();
        }
        if let Some(old_spec) = self.current_spectrum.take() {
            old_spec.store(false, Ordering::Relaxed);
        }
        // also throws away a staged track
        swap_player(&mut out.player, &out.mixer, self.volume).stop();
        self.preloaded = None;
        self.current_path = Some(path.clone());
        self.current_fade = Some(fade.clone());
        self.current_spectrum = Some(spectrum);
        self.pos_offset = offset;
        self.last_pos = offset;
        self.seeking = None;
        self.paused = false;
        out.player.append(Fade::pass(src, fade));
        let _ = self.app.emit("track_changed", &path);
        let _ = self.app.emit("state_changed", "playing");
    }

    fn preload(&mut self, path: Option<String>, fade_secs: f64) {
        // the staged one may have begun since the tick: then it is the track on now, and the
        // frontend needs to hear it before anything else. Its own next preload arrives once it
        // has, so this one is stale and staging it would be wrong
        if self.announce_switch() {
            return;
        }
        self.cancel_preloaded();
        if self.asleep {
            self.held_next = path.map(|p| (p, fade_secs));
        } else if let Some(path) = path {
            self.stage_track(path, fade_secs);
        }
    }

    fn pause(&mut self) {
        self.paused = true;
        if let Some(out) = &self.output {
            out.player.pause();
            if let Some(og) = &out.outgoing {
                og.player.pause();
            }
        }
        let _ = self.app.emit("state_changed", "paused");
    }

    fn stop(&mut self) {
        self.stop_outgoing();
        self.cancel_preloaded();
        self.held_next = None;
        if let Some(old_fade) = self.current_fade.take() {
            old_fade.cancel();
        }
        if let Some(old_spec) = self.current_spectrum.take() {
            old_spec.store(false, Ordering::Relaxed);
        }
        if let Some(out) = &mut self.output {
            // not `clear`: that waits for the output, which can stand still
            swap_player(&mut out.player, &out.mixer, self.volume).stop();
        }
        self.current_path = None;
        self.duration = 0.0;
        self.pos_offset = 0.0;
        self.last_pos = 0.0;
        self.seeking = None;
        self.paused = false;
        self.was_playing = false;
    }

    fn resume(&mut self) {
        if self.asleep {
            self.reopen(false);
        }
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
            if let Some(og) = &out.outgoing {
                og.player.play();
            }
            let _ = self.app.emit("state_changed", "playing");
        }
    }

    fn seek(&mut self, secs: f64) {
        self.stop_outgoing();
        if let Some(fade) = &self.current_fade {
            fade.finish_fade_in();
        }
        let max = if self.duration > 0.0 {
            self.duration
        } else {
            f64::INFINITY
        };
        let target = secs.clamp(0.0, max);
        if let Some(out) = &self.output {
            // only the source on now moves; a staged one still starts from its beginning
            self.seeking = Some((target, start_seek(&out.player, Duration::from_secs_f64(target))));
            self.finish_seek(SEEK_WAIT);
        } else {
            self.last_pos = target;
            // no tick tells the frontend while the output is closed
            let _ = self.app.emit("position", (target, self.duration));
        }
    }

    /// Waits up to `wait` for the output to take a seek. Until then the track counts as at the target.
    fn finish_seek(&mut self, wait: Duration) {
        let Some((target, done)) = &self.seeking else {
            return;
        };
        match done.recv_timeout(wait) {
            Err(mpsc::RecvTimeoutError::Timeout) => return,
            Ok(true) => {
                // rodio's TrackPosition now reports from `target`, so drop any pre-append offset
                self.pos_offset = 0.0;
                self.last_pos = *target;
            }
            _ => {}
        }
        self.seeking = None;
    }

    fn set_volume(&mut self, v: f32) {
        self.volume = v.clamp(0.0, 1.0);
        if let Some(out) = &self.output {
            out.player.set_volume(self.volume);
            if let Some(og) = &out.outgoing {
                og.player.set_volume(self.volume);
            }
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
        // closed with nothing to keep: the next track opens the chosen device
        if !already_on_choice && !(self.asleep && self.current_path.is_none()) {
            self.reopen(true);
        }
    }

    fn tick(&mut self, already_switched: bool) {
        if self.asleep {
            return;
        }
        self.finish_seek(Duration::ZERO);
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

        if let Some(out) = &mut self.output {
            if out.outgoing.as_ref().is_some_and(|og| og.player.empty()) {
                out.outgoing = None;
                out.fading.store(false, Ordering::Relaxed);
            }
        }

        let mut switched = already_switched || self.announce_switch();
        if !switched {
            if let Some(Preloaded::Crossfade { fade_secs, .. }) = &self.preloaded {
                let fade_secs = *fade_secs;
                let (empty, is_paused) = match &self.output {
                    Some(out) => (out.player.empty(), out.player.is_paused()),
                    None => (true, true),
                };
                if empty && self.was_playing {
                    // Track ran out earlier than its reported duration: start the staged track cleanly
                    self.begin_crossfade(0.0);
                    switched = true;
                } else if !empty && !is_paused {
                    let pos = self.current_pos();
                    let remaining = (self.duration - pos).max(0.0);
                    if remaining <= fade_secs {
                        self.begin_crossfade(remaining.min(fade_secs));
                        switched = true;
                    }
                }
            }
        }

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
            self.current_fade = None;
            self.current_spectrum = None;
            self.pos_offset = 0.0;
            self.last_pos = 0.0;
            self.seeking = None;
            self.paused = false;
            let _ = self.app.emit("track_ended", ended);
        }
        self.was_playing = playing;
        // the old track can still fade out after the new one ended; a pause stops both
        let fading = !self.paused && self.output.as_ref().is_some_and(|o| o.outgoing.is_some());
        if idle_too_long(&mut self.idle_since, playing || fading, Instant::now()) && self.output.is_some() {
            self.sleep();
        }
    }
}

/// Starts the audio thread and returns the channel for sending it [`Cmd`]s.
///
/// The thread loops: it waits up to 100 ms for a command, handles it, and runs a tick that reports
/// position, notices track endings or gapless hand-overs, and recovers from device changes (see the
/// [module docs](self)). While the output is closed it only waits for commands. It exits when every
/// [`Sender`] is dropped.
///
/// If no output device is available when a track should play, the thread stays alive and tries again on
/// [`Cmd::Play`], [`Cmd::Resume`], [`Cmd::SetDevice`], or when a device appears later.
pub fn spawn(app: AppHandle, eq_state: Arc<EqState>, rg_state: Arc<ReplayGainState>) -> Sender<Cmd> {
    let (tx, rx) = mpsc::channel::<Cmd>();
    std::thread::spawn(move || {
        let mut engine = Engine::new(app, eq_state, rg_state);
        loop {
            // with the output closed there is nothing to watch, only commands to wait for
            let cmd = rx.recv_timeout(if engine.asleep { Duration::from_secs(3600) } else { Duration::from_millis(100) });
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
                Ok(Cmd::Preload(path, fade_secs)) => engine.preload(path, fade_secs),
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
    fn the_output_closes_only_after_a_long_silence() {
        let (start, mut since) = (Instant::now(), None);
        let mut at = |secs, busy| idle_too_long(&mut since, busy, start + Duration::from_secs(secs));
        assert!(!at(0, false));
        assert!(!at(29, false));
        // a song in between starts the count again
        assert!(!at(30, true));
        assert!(!at(31, false));
        assert!(!at(60, false));
        assert!(at(61, false));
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

    #[test]
    fn equal_power_curve_keeps_constant_power_and_smooth_steps() {
        let total = 48_000_u64;
        let mut prev_in = -1.0_f32;
        let mut prev_out = 2.0_f32;
        for frame in (0..total).step_by(97) {
            let g_in = equal_power_in(frame, total);
            let g_out = equal_power_out(frame, total);
            let power = g_in * g_in + g_out * g_out;
            assert!((power - 1.0).abs() < 1e-5, "frame {frame}: g_in={g_in} g_out={g_out} power={power}");
            assert!(g_in >= prev_in, "fade-in must be monotonic");
            assert!(g_out <= prev_out, "fade-out must be monotonic");
            prev_in = g_in;
            prev_out = g_out;
        }
        assert_eq!(equal_power_in(0, total), 0.0);
        assert_eq!(equal_power_out(0, total), 1.0);
        assert!((equal_power_in(total / 2, total) - std::f32::consts::FRAC_1_SQRT_2).abs() < 1e-5);
        assert!((equal_power_out(total / 2, total) - std::f32::consts::FRAC_1_SQRT_2).abs() < 1e-5);
        assert_eq!(equal_power_in(total, total), 1.0);
        assert_eq!(equal_power_out(total, total), 0.0);
    }

    #[test]
    fn effective_fade_length_respects_short_songs_and_unknown_durations() {
        // normal long songs keep the requested fade
        assert_eq!(effective_fade_secs(6.0, 200.0, 180.0), 6.0);
        assert_eq!(effective_fade_secs(12.0, 30.0, 30.0), 12.0);
        // short current or next song caps at half its length
        assert_eq!(effective_fade_secs(6.0, 8.0, 200.0), 4.0);
        assert_eq!(effective_fade_secs(12.0, 200.0, 10.0), 5.0);
        assert_eq!(effective_fade_secs(12.0, 6.0, 10.0), 3.0);
        // disabled, negative, non-finite or unknown length -> gapless (0.0)
        assert_eq!(effective_fade_secs(0.0, 200.0, 200.0), 0.0);
        assert_eq!(effective_fade_secs(-3.0, 200.0, 200.0), 0.0);
        assert_eq!(effective_fade_secs(f64::NAN, 200.0, 200.0), 0.0);
        assert_eq!(effective_fade_secs(6.0, 0.0, 200.0), 0.0);
        assert_eq!(effective_fade_secs(6.0, 200.0, 0.0), 0.0);
    }

    #[test]
    fn fade_out_ends_after_fade_and_steps_per_frame_for_stereo() {
        // 1 second stereo constant 1.0 at 1000 Hz = 1000 frames = 2000 samples
        let ctrl = Arc::new(FadeControl::new());
        let src = SamplesBuffer::new(nz!(2), nz!(1000), vec![1.0_f32; 2000]);
        let mut fade = Fade::pass(src, Arc::clone(&ctrl));

        // 100 frames (200 samples) pass through bit-identical before fade-out triggers
        for _ in 0..200 {
            assert_eq!(fade.next().unwrap().to_bits(), 1.0_f32.to_bits());
        }

        // Trigger a 250 ms (250 frame = 500 sample) fade-out
        ctrl.start_fade_out(0.25);
        let faded: Vec<f32> = fade.collect();
        assert_eq!(faded.len(), 500, "outgoing source must end right after the fade");
        // Stereo pairs must get identical gain and change smoothly each frame
        let mut max_step = 0.0_f32;
        for f in 0..250 {
            let l = faded[f * 2];
            let r = faded[f * 2 + 1];
            assert_eq!(l, r, "stereo channels diverged at frame {f}");
            let expected = equal_power_out(f as u64, 250);
            assert!((l - expected).abs() < 1e-6);
            if f > 0 {
                max_step = max_step.max((faded[(f - 1) * 2] - l).abs());
            }
        }
        assert!(max_step < 0.01, "per-frame step was too coarse: {max_step}");
    }

    #[test]
    fn fade_cancel_in_the_middle_stops_at_once() {
        let ctrl = Arc::new(FadeControl::new());
        let src = SamplesBuffer::new(nz!(1), nz!(1000), vec![0.8_f32; 1000]);
        let mut fade = Fade::pass(src, Arc::clone(&ctrl));

        ctrl.start_fade_out(0.5);
        for _ in 0..100 {
            assert!(fade.next().is_some());
        }
        ctrl.cancel();
        assert_eq!(fade.next(), None, "cancelled outgoing source must yield None immediately");
        assert_eq!(fade.next(), None);
    }

    #[test]
    fn fade_in_reaches_unity_and_seek_finishes_fade_in_at_once() {
        // Complete fade-in over 200 frames, then bit-identical passthrough
        let ctrl = Arc::new(FadeControl::new());
        let src = SamplesBuffer::new(nz!(1), nz!(1000), vec![0.5_f32; 400]);
        let out: Vec<f32> = Fade::fade_in(src, 0.2, ctrl).collect();
        assert_eq!(out.len(), 400);
        assert_eq!(out[0], 0.0);
        assert!((out[100] - 0.5 * std::f32::consts::FRAC_1_SQRT_2).abs() < 1e-5);
        for &s in &out[200..] {
            assert_eq!(s.to_bits(), 0.5_f32.to_bits());
        }

        // Seeking mid-fade-in jumps straight to unity gain
        let ctrl2 = Arc::new(FadeControl::new());
        let src2 = SamplesBuffer::new(nz!(1), nz!(1000), vec![0.5_f32; 400]);
        let mut fade2 = Fade::fade_in(src2, 0.2, Arc::clone(&ctrl2));
        for _ in 0..20 {
            let _ = fade2.next();
        }
        fade2.try_seek(Duration::from_millis(50)).unwrap();
        assert_eq!(fade2.next().unwrap().to_bits(), 0.5_f32.to_bits());
    }

    #[test]
    fn soft_limiter_prevents_clipping_during_crossfade_and_bypasses_when_inactive() {
        // Inactive limiter is bit-identical even above 1.0
        let active = Arc::new(AtomicBool::new(false));
        let raw = vec![0.0_f32, -0.5, 0.95, 1.35, -1.4];
        let bypassed: Vec<f32> = SoftLimiter {
            inner: SamplesBuffer::new(nz!(1), nz!(48_000), raw.clone()),
            active: Arc::clone(&active),
        }
        .collect();
        for (a, b) in raw.iter().zip(bypassed.iter()) {
            assert_eq!(a.to_bits(), b.to_bits());
        }

        // Two full-scale tracks crossfading through a mixer + active SoftLimiter never exceed 1.0
        active.store(true, Ordering::Release);
        let (mixer, mix_out) = rodio::mixer::mixer(nz!(1), nz!(1000));
        let out_ctrl = Arc::new(FadeControl::new());
        out_ctrl.start_fade_out(0.2);
        let in_ctrl = Arc::new(FadeControl::new());
        mixer.add(Fade::pass(SamplesBuffer::new(nz!(1), nz!(1000), vec![1.0_f32; 200]), out_ctrl));
        mixer.add(Fade::fade_in(SamplesBuffer::new(nz!(1), nz!(1000), vec![1.0_f32; 200]), 0.2, in_ctrl));

        let mixed: Vec<f32> = SoftLimiter {
            inner: mix_out,
            active,
        }
        .collect();
        assert_eq!(mixed.len(), 200);
        let peak = mixed.iter().map(|s| s.abs()).fold(0.0_f32, f32::max);
        assert!(peak > 0.95 && peak < 1.0, "expected smoothly limited peak near 1.0, got {peak}");
        // Below the knee, soft_limit is bit-identical
        assert_eq!(soft_limit(0.85).to_bits(), 0.85_f32.to_bits());
        assert_eq!(soft_limit(-0.85).to_bits(), (-0.85_f32).to_bits());
    }

    #[test]
    fn a_new_track_plays_after_the_old_one_is_cut_off() {
        let (mixer, mut out) = rodio::mixer::mixer(nz!(2), nz!(48_000));
        mixer.add(rodio::source::Zero::new(nz!(2), nz!(48_000)));
        let tone = |level| SamplesBuffer::new(nz!(2), nz!(48_000), vec![level; 96_000]);
        let mut player = Arc::new(rodio::Player::connect_new(&mixer));
        let old = Arc::new(FadeControl::new());
        player.append(Fade::pass(tone(0.1), Arc::clone(&old)));
        // stop between two of rodio's 5 ms control ticks
        assert_eq!(out.by_ref().take(1000).last(), Some(0.1));
        old.cancel();
        swap_player(&mut player, &mixer, 1.0).stop();
        player.append(Fade::pass(tone(0.5), Arc::new(FadeControl::new())));
        assert_eq!(out.by_ref().take(2000).last(), Some(0.5));
        assert!(!player.empty());
    }

    #[test]
    fn a_seek_waits_for_a_stalled_output_without_holding_anyone_up() {
        let (mixer, mut out) = rodio::mixer::mixer(nz!(1), nz!(1000));
        mixer.add(rodio::source::Zero::new(nz!(1), nz!(1000)));
        let player = Arc::new(rodio::Player::connect_new(&mixer));
        let sound = [vec![0.1; 5000], vec![0.5; 5000]].concat();
        player.append(Fade::pass(SamplesBuffer::new(nz!(1), nz!(1000), sound), Arc::new(FadeControl::new())));
        assert_eq!(out.by_ref().take(100).last(), Some(0.1));
        // nobody pulls samples now, as with a closed lid
        let done = start_seek(&player, Duration::from_secs(7));
        assert_eq!(done.recv_timeout(Duration::from_millis(100)), Err(mpsc::RecvTimeoutError::Timeout));
        // the output comes back, and the seek is carried out
        assert_eq!(out.by_ref().take(100).last(), Some(0.5));
        assert_eq!(done.recv_timeout(Duration::from_secs(5)), Ok(true));
        assert!(player.get_pos() >= Duration::from_secs(7));
        // a cut-off while a seek is waiting still silences the old track
        let mut player = player;
        let _waiting = start_seek(&player, Duration::from_secs(6));
        std::thread::sleep(Duration::from_millis(50));
        swap_player(&mut player, &mixer, 1.0).stop();
        assert_eq!(out.by_ref().take(100).last(), Some(0.0));
    }
}
