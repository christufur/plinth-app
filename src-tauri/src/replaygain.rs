//! ReplayGain loudness normalization read at decode time and applied per source.
//!
//! Each decoded track gets its own [`GainSource`] carrying the file's track and album tags, so a
//! gapless hand-over switches cleanly from one track's gain to the next. Mode and preamp live in
//! a shared [`ReplayGainState`] packed into a single `AtomicU64`, so live changes take effect on
//! the playing track without locking or allocating in the audio callback.
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

/// Minimum allowed ReplayGain preamp, in dB.
pub const MIN_PREAMP_DB: f32 = -24.0;

/// Maximum allowed ReplayGain preamp, in dB.
pub const MAX_PREAMP_DB: f32 = 24.0;

/// Offset between EBU R128's -23 LUFS reference and ReplayGain 2.0's -18 LUFS reference.
const R128_TO_REPLAYGAIN_DB: f32 = 5.0;

/// How many frames between atomic polls in the audio callback.
const POLL_INTERVAL_FRAMES: u32 = 32;

/// Loudness tags read from a file.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ReplayGain {
    /// Track gain in dB relative to ReplayGain's -18 LUFS reference.
    pub track_gain: Option<f32>,
    /// Track peak sample amplitude (`> 0.0`), where `1.0` is full scale.
    pub track_peak: Option<f32>,
    /// Album gain in dB relative to ReplayGain's -18 LUFS reference.
    pub album_gain: Option<f32>,
    /// Album peak sample amplitude (`> 0.0`), where `1.0` is full scale.
    pub album_peak: Option<f32>,
}

/// Which ReplayGain tag to apply during playback.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ReplayGainMode {
    /// Apply no ReplayGain adjustment.
    #[default]
    Off,
    /// Normalize each track to the same loudness.
    Track,
    /// Normalize whole albums together, falling back to track gain when album gain is absent.
    Album,
}

impl ReplayGainMode {
    fn to_u8(self) -> u8 {
        match self {
            Self::Off => 0,
            Self::Track => 1,
            Self::Album => 2,
        }
    }

    fn from_u8(v: u8) -> Self {
        match v {
            1 => Self::Track,
            2 => Self::Album,
            _ => Self::Off,
        }
    }
}

/// Validated ReplayGain settings.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ReplayGainParams {
    /// Active mode.
    pub mode: ReplayGainMode,
    /// Extra preamp in dB, clamped to [`MIN_PREAMP_DB`]..=[`MAX_PREAMP_DB`].
    pub preamp: f32,
}

impl ReplayGainParams {
    /// Validates and clamps incoming ReplayGain settings.
    ///
    /// # Errors
    ///
    /// When `preamp` is `NaN` or infinite.
    pub fn from_input(mode: ReplayGainMode, preamp: f32) -> Result<Self, String> {
        if !preamp.is_finite() {
            return Err("ReplayGain preamp must be finite".into());
        }
        Ok(Self {
            mode,
            preamp: preamp.clamp(MIN_PREAMP_DB, MAX_PREAMP_DB),
        })
    }

    fn pack(self) -> u64 {
        ((self.mode.to_u8() as u64) << 32) | (self.preamp.to_bits() as u64)
    }

    fn unpack(raw: u64) -> Self {
        let mode = ReplayGainMode::from_u8((raw >> 32) as u8);
        let preamp = f32::from_bits(raw as u32);
        Self { mode, preamp }
    }
}

/// Shared ReplayGain settings read lock-free by every active and staged [`GainSource`].
pub struct ReplayGainState {
    packed: AtomicU64,
}

impl Default for ReplayGainState {
    fn default() -> Self {
        Self::new()
    }
}

impl ReplayGainState {
    /// Creates a ReplayGain state with mode `Off` and `0.0 dB` preamp.
    pub fn new() -> Self {
        Self {
            packed: AtomicU64::new(ReplayGainParams::default().pack()),
        }
    }

    /// Updates the shared mode and preamp atomically.
    pub fn update(&self, params: ReplayGainParams) {
        self.packed.store(params.pack(), Ordering::Release);
    }

    fn load_raw(&self) -> u64 {
        self.packed.load(Ordering::Acquire)
    }
}

/// Parses a ReplayGain dB string such as `"-6.54 dB"` or `"+1.2"`.
fn parse_gain_db(s: &str) -> Option<f32> {
    let s = s.trim();
    let num = s
        .strip_suffix("dB")
        .or_else(|| s.strip_suffix("db"))
        .or_else(|| s.strip_suffix("DB"))
        .or_else(|| s.strip_suffix("Db"))
        .unwrap_or(s)
        .trim();
    let v: f32 = num.parse().ok()?;
    v.is_finite().then_some(v)
}

/// Parses a ReplayGain peak string such as `"0.988547"`.
fn parse_peak(s: &str) -> Option<f32> {
    let v: f32 = s.trim().parse().ok()?;
    (v.is_finite() && v > 0.0).then_some(v)
}

/// Parses an RFC 7845 / EBU R128 Q7.8 integer gain string (in 1/256 dB relative to -23 LUFS)
/// and converts it to ReplayGain's -18 LUFS reference.
fn parse_r128_gain_db(s: &str) -> Option<f32> {
    let q: i16 = s.trim().parse().ok()?;
    Some(q as f32 / 256.0 + R128_TO_REPLAYGAIN_DB)
}

/// Extracts ReplayGain and R128 tags from a single lofty [`Tag`](lofty::tag::Tag).
fn extract_from_tag(tag: &lofty::tag::Tag, out: &mut ReplayGain) {
    use lofty::tag::ItemKey;

    let find = |key: ItemKey, fallback_name: &str| -> Option<&str> {
        if let Some(v) = tag.get_string(key) {
            return Some(v);
        }
        // fall back to matching the item description case-insensitively for non-standard taggers
        tag.items().find_map(|item| {
            item.description()
                .eq_ignore_ascii_case(fallback_name)
                .then(|| item.value().text())
                .flatten()
        })
    };

    if out.track_gain.is_none() {
        out.track_gain = find(ItemKey::ReplayGainTrackGain, "REPLAYGAIN_TRACK_GAIN")
            .and_then(parse_gain_db)
            .or_else(|| find(ItemKey::R128TrackGain, "R128_TRACK_GAIN").and_then(parse_r128_gain_db));
    }
    if out.track_peak.is_none() {
        out.track_peak = find(ItemKey::ReplayGainTrackPeak, "REPLAYGAIN_TRACK_PEAK").and_then(parse_peak);
    }
    if out.album_gain.is_none() {
        out.album_gain = find(ItemKey::ReplayGainAlbumGain, "REPLAYGAIN_ALBUM_GAIN")
            .and_then(parse_gain_db)
            .or_else(|| find(ItemKey::R128AlbumGain, "R128_ALBUM_GAIN").and_then(parse_r128_gain_db));
    }
    if out.album_peak.is_none() {
        out.album_peak = find(ItemKey::ReplayGainAlbumPeak, "REPLAYGAIN_ALBUM_PEAK").and_then(parse_peak);
    }
}

/// Reads ReplayGain and R128 tags from `path` without decoding its audio properties.
///
/// Never fails; returns an empty [`ReplayGain`] when the file cannot be read or carries no
/// loudness tags.
pub fn read_from_path(path: &Path) -> ReplayGain {
    use lofty::prelude::*;
    let Ok(probe) = lofty::probe::Probe::open(path) else {
        return ReplayGain::default();
    };
    let Ok(file) = probe
        .options(lofty::config::ParseOptions::new().read_properties(false))
        .read()
    else {
        return ReplayGain::default();
    };
    let mut out = ReplayGain::default();
    if let Some(primary) = file.primary_tag() {
        extract_from_tag(primary, &mut out);
    }
    for tag in file.tags() {
        extract_from_tag(tag, &mut out);
    }
    out
}

/// Computes the linear scale factor for `tags` under `params`.
///
/// Returns `1.0` when ReplayGain is off or the track carries no applicable gain tag. In album
/// mode, a missing album gain falls back to the track gain and peak. When a peak is known, the
/// factor is capped so `gain * peak <= 1.0`.
pub fn linear_gain(tags: ReplayGain, params: ReplayGainParams) -> f32 {
    let (gain_db, peak) = match params.mode {
        ReplayGainMode::Off => return 1.0,
        ReplayGainMode::Track => (tags.track_gain, tags.track_peak),
        ReplayGainMode::Album => match tags.album_gain {
            Some(ag) => (Some(ag), tags.album_peak.or(tags.track_peak)),
            None => (tags.track_gain, tags.track_peak),
        },
    };
    let Some(gain_db) = gain_db else {
        return 1.0;
    };
    let total_db = gain_db + params.preamp;
    let mut gain = 10.0_f32.powf(total_db / 20.0);
    if !gain.is_finite() {
        return 1.0;
    }
    if let Some(p) = peak {
        if p > 0.0 && p.is_finite() && gain * p > 1.0 {
            gain = 1.0 / p;
        }
    }
    gain
}

/// A [`rodio::Source`] wrapper that scales one track using its own [`ReplayGain`] tags and the
/// live [`ReplayGainState`].
pub struct GainSource<S> {
    input: S,
    tags: ReplayGain,
    state: Arc<ReplayGainState>,
    seen_raw: u64,
    cur_gain: f32,
    target_gain: f32,
    step_gain: f32,
    ramp_frames: u32,
    sample_rate: u32,
    channels: usize,
    chan_idx: usize,
    poll_countdown: u32,
}

impl<S: rodio::Source> GainSource<S> {
    /// Wraps `input` with per-track ReplayGain scaling driven by `state`.
    pub fn new(input: S, tags: ReplayGain, state: Arc<ReplayGainState>) -> Self {
        let seen_raw = state.load_raw();
        let gain = linear_gain(tags, ReplayGainParams::unpack(seen_raw));
        let sample_rate = input.sample_rate().get();
        let channels = (input.channels().get() as usize).max(1);
        Self {
            input,
            tags,
            state,
            seen_raw,
            cur_gain: gain,
            target_gain: gain,
            step_gain: 0.0,
            ramp_frames: 0,
            sample_rate,
            channels,
            chan_idx: 0,
            poll_countdown: POLL_INTERVAL_FRAMES,
        }
    }

    fn poll_state(&mut self) {
        let raw = self.state.load_raw();
        if raw == self.seen_raw {
            return;
        }
        self.seen_raw = raw;
        let target = linear_gain(self.tags, ReplayGainParams::unpack(raw));
        let ramp = (self.sample_rate / 100).max(1);
        self.target_gain = target;
        self.step_gain = (target - self.cur_gain) / ramp as f32;
        self.ramp_frames = ramp;
    }
}

impl<S: rodio::Source> Iterator for GainSource<S> {
    type Item = rodio::Sample;

    #[inline]
    fn next(&mut self) -> Option<Self::Item> {
        let sample = self.input.next()?;
        if self.chan_idx == 0 {
            self.sample_rate = self.input.sample_rate().get();
            self.channels = (self.input.channels().get() as usize).max(1);
            if self.poll_countdown == 0 {
                self.poll_countdown = POLL_INTERVAL_FRAMES;
                self.poll_state();
            } else {
                self.poll_countdown -= 1;
            }
            if self.ramp_frames > 0 {
                self.cur_gain += self.step_gain;
                self.ramp_frames -= 1;
                if self.ramp_frames == 0 {
                    self.cur_gain = self.target_gain;
                    self.step_gain = 0.0;
                }
            }
        }
        self.chan_idx += 1;
        if self.chan_idx >= self.channels {
            self.chan_idx = 0;
        }
        if self.cur_gain == 1.0 && self.ramp_frames == 0 {
            Some(sample)
        } else {
            Some(sample * self.cur_gain)
        }
    }

    #[inline]
    fn size_hint(&self) -> (usize, Option<usize>) {
        self.input.size_hint()
    }
}

impl<S: rodio::Source> rodio::Source for GainSource<S> {
    #[inline]
    fn current_span_len(&self) -> Option<usize> {
        self.input.current_span_len()
    }

    #[inline]
    fn channels(&self) -> rodio::ChannelCount {
        self.input.channels()
    }

    #[inline]
    fn sample_rate(&self) -> rodio::SampleRate {
        self.input.sample_rate()
    }

    #[inline]
    fn total_duration(&self) -> Option<Duration> {
        self.input.total_duration()
    }

    #[inline]
    fn try_seek(&mut self, pos: Duration) -> Result<(), rodio::source::SeekError> {
        self.chan_idx = 0;
        self.input.try_seek(pos)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rodio::buffer::SamplesBuffer;
    use rodio::math::nz;

    #[test]
    fn replaygain_math_album_fallback_and_peak_limit() {
        let tags = ReplayGain {
            track_gain: Some(-6.0),
            track_peak: Some(0.9),
            album_gain: Some(-12.0),
            album_peak: Some(1.0),
        };

        // off always returns exact unity
        assert_eq!(linear_gain(tags, ReplayGainParams { mode: ReplayGainMode::Off, preamp: 6.0 }), 1.0);

        // -6 dB is ~0.5012
        let g = linear_gain(tags, ReplayGainParams { mode: ReplayGainMode::Track, preamp: 0.0 });
        assert!((g - 10.0_f32.powf(-6.0 / 20.0)).abs() < 1e-5);

        // album mode uses album gain (-12 dB ~= 0.2512)
        let g_alb = linear_gain(tags, ReplayGainParams { mode: ReplayGainMode::Album, preamp: 0.0 });
        assert!((g_alb - 10.0_f32.powf(-12.0 / 20.0)).abs() < 1e-5);

        // album mode falls back to track gain when album gain is missing
        let track_only = ReplayGain {
            track_gain: Some(-6.0),
            track_peak: Some(0.8),
            album_gain: None,
            album_peak: None,
        };
        let g_fb = linear_gain(track_only, ReplayGainParams { mode: ReplayGainMode::Album, preamp: 0.0 });
        assert!((g_fb - 10.0_f32.powf(-6.0 / 20.0)).abs() < 1e-5);

        // peak limiting caps gain so gain * peak <= 1.0 (here +6 dB boost with peak 0.8 would be 1.6 > 1.0)
        let loud_boost = ReplayGain {
            track_gain: Some(6.0),
            track_peak: Some(0.8),
            album_gain: None,
            album_peak: None,
        };
        let capped = linear_gain(loud_boost, ReplayGainParams { mode: ReplayGainMode::Track, preamp: 0.0 });
        assert!((capped - 1.25).abs() < 1e-6);
        assert!(capped * 0.8 <= 1.000_001);

        // preamp is included before peak limiting
        let with_preamp = linear_gain(
            ReplayGain { track_gain: Some(-6.0), track_peak: Some(0.5), ..Default::default() },
            ReplayGainParams { mode: ReplayGainMode::Track, preamp: 12.0 },
        );
        // net +6 dB (~1.995), 1.995 * 0.5 = 0.9976 <= 1.0, so not clipped
        assert!((with_preamp - 10.0_f32.powf(6.0 / 20.0)).abs() < 1e-5);

        // with peak 0.9 and net +6 dB, capped at 1 / 0.9
        let capped_preamp = linear_gain(
            ReplayGain { track_gain: Some(-6.0), track_peak: Some(0.9), ..Default::default() },
            ReplayGainParams { mode: ReplayGainMode::Track, preamp: 12.0 },
        );
        assert!((capped_preamp - 1.0 / 0.9).abs() < 1e-5);
        assert!(capped_preamp * 0.9 <= 1.000_001);

        // untagged files stay at unity
        assert_eq!(linear_gain(ReplayGain::default(), ReplayGainParams { mode: ReplayGainMode::Track, preamp: 3.0 }), 1.0);
    }

    #[test]
    fn parses_replaygain_and_r128_strings() {
        assert_eq!(parse_gain_db("-6.54 dB"), Some(-6.54));
        assert_eq!(parse_gain_db(" +2.5 DB "), Some(2.5));
        assert_eq!(parse_gain_db("-3.0"), Some(-3.0));
        assert_eq!(parse_gain_db("NaN dB"), None);
        assert_eq!(parse_gain_db("not-a-number"), None);
        // non-ASCII suffix must not panic
        assert_eq!(parse_gain_db("🎵"), None);

        assert_eq!(parse_peak("0.988547"), Some(0.988547));
        assert_eq!(parse_peak("0.0"), None);
        assert_eq!(parse_peak("-1.0"), None);

        // R128 Q7.8: -512 / 256 = -2.0 dB relative to -23 LUFS -> +3.0 dB relative to -18 LUFS
        assert_eq!(parse_r128_gain_db("-512"), Some(3.0));
        assert_eq!(parse_r128_gain_db("0"), Some(5.0));
        assert_eq!(parse_r128_gain_db("256"), Some(6.0));
        assert_eq!(parse_r128_gain_db("bad"), None);
    }

    #[test]
    fn reads_replaygain_and_r128_tags_from_file() {
        use lofty::{config::WriteOptions, prelude::*, tag::{ItemKey, Tag, TagType}};
        let dir = std::env::temp_dir().join("plinth_rg_tag_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/tone.aiff");

        let p = dir.join("rg.aiff");
        std::fs::copy(&fixture, &p).unwrap();
        let mut tag = Tag::new(TagType::Id3v2);
        tag.insert_text(ItemKey::ReplayGainTrackGain, "-5.25 dB".into());
        tag.insert_text(ItemKey::ReplayGainTrackPeak, "0.95".into());
        tag.insert_text(ItemKey::ReplayGainAlbumGain, "-7.50 dB".into());
        tag.insert_text(ItemKey::ReplayGainAlbumPeak, "0.99".into());
        tag.save_to_path(&p, WriteOptions::default()).unwrap();

        let rg = read_from_path(&p);
        assert_eq!(rg.track_gain, Some(-5.25));
        assert_eq!(rg.track_peak, Some(0.95));
        assert_eq!(rg.album_gain, Some(-7.50));
        assert_eq!(rg.album_peak, Some(0.99));

        // R128_TRACK_GAIN stored on a tag without ReplayGainTrackGain
        let mut vorbis = Tag::new(TagType::VorbisComments);
        vorbis.insert_text(ItemKey::R128TrackGain, "-1280".into());
        let mut extracted = ReplayGain::default();
        extract_from_tag(&vorbis, &mut extracted);
        // -1280 / 256 = -5.0 dB + 5.0 dB reference offset = 0.0 dB
        assert_eq!(extracted.track_gain, Some(0.0));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn gain_source_updates_live_and_keeps_per_track_gain() {
        let state = Arc::new(ReplayGainState::new());
        state.update(ReplayGainParams::from_input(ReplayGainMode::Track, 0.0).unwrap());

        let tags_a = ReplayGain { track_gain: Some(-6.0), track_peak: Some(1.0), ..Default::default() };
        let tags_b = ReplayGain { track_gain: Some(-12.0), track_peak: Some(1.0), ..Default::default() };

        let (tx, queue_out) = rodio::queue::queue(false);
        tx.append(GainSource::new(SamplesBuffer::new(nz!(1), nz!(48_000), vec![1.0; 100]), tags_a, Arc::clone(&state)));
        tx.append(GainSource::new(SamplesBuffer::new(nz!(1), nz!(48_000), vec![1.0; 100]), tags_b, Arc::clone(&state)));

        let out: Vec<f32> = queue_out.collect();
        assert_eq!(out.len(), 200);
        // track A gets -6 dB, track B immediately gets -12 dB at the handover
        assert!((out[0] - 10.0_f32.powf(-6.0 / 20.0)).abs() < 1e-5);
        assert!((out[99] - 10.0_f32.powf(-6.0 / 20.0)).abs() < 1e-5);
        assert!((out[100] - 10.0_f32.powf(-12.0 / 20.0)).abs() < 1e-5);
        assert!((out[199] - 10.0_f32.powf(-12.0 / 20.0)).abs() < 1e-5);

        // live update on a playing source ramps to unity when turned off
        let mut live = GainSource::new(SamplesBuffer::new(nz!(1), nz!(48_000), vec![1.0; 2000]), tags_a, Arc::clone(&state));
        let first = live.next().unwrap();
        assert!((first - 10.0_f32.powf(-6.0 / 20.0)).abs() < 1e-5);
        state.update(ReplayGainParams::from_input(ReplayGainMode::Off, 0.0).unwrap());
        let rest: Vec<f32> = live.collect();
        assert_eq!(rest.last().copied(), Some(1.0));
    }
}
