//! A 10-band peaking biquad equalizer implemented as a [`rodio::Source`] wrapper.
//!
//! Settings live in a shared [`EqState`] that the frontend updates through `set_eq`. The audio
//! callback reads it without locking or allocating, and smoothly ramps biquad coefficients over
//! ~10 ms so live adjustments never click. When disabled, samples pass through bit-identical.
use crate::spectrum;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Number of graphic EQ bands.
pub const BAND_COUNT: usize = 10;

/// Center frequencies of the 10 EQ bands, in Hz.
pub const BAND_FREQS: [f64; BAND_COUNT] = [
    31.0, 62.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0,
];

/// Quality factor (~1.41, one-octave bandwidth) for each peaking biquad.
const Q: f64 = std::f64::consts::SQRT_2;

/// Minimum allowed band gain, in dB.
pub const MIN_GAIN_DB: f32 = -12.0;

/// Maximum allowed band gain, in dB.
pub const MAX_GAIN_DB: f32 = 12.0;

/// Minimum allowed preamp gain, in dB.
pub const MIN_PREAMP_DB: f32 = -24.0;

/// Maximum allowed preamp gain, in dB.
pub const MAX_PREAMP_DB: f32 = 24.0;

/// Maximum channel count processed with independent filter state without heap allocation.
const MAX_CHANNELS: usize = 8;

/// How many frames between atomic version polls in the audio loop (~0.67 ms at 48 kHz).
const POLL_INTERVAL_FRAMES: u32 = 32;

/// Validated equalizer parameters.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EqParams {
    /// Whether the equalizer is active.
    pub enabled: bool,
    /// Preamp gain in dB, clamped to [`MIN_PREAMP_DB`]..=[`MAX_PREAMP_DB`].
    pub preamp: f32,
    /// Per-band gains in dB, each clamped to [`MIN_GAIN_DB`]..=[`MAX_GAIN_DB`].
    pub gains: [f32; BAND_COUNT],
}

impl Default for EqParams {
    fn default() -> Self {
        Self {
            enabled: false,
            preamp: 0.0,
            gains: [0.0; BAND_COUNT],
        }
    }
}

impl EqParams {
    /// Validates and clamps incoming EQ parameters.
    ///
    /// # Errors
    ///
    /// When `gains` does not have [`BAND_COUNT`] entries, or when `preamp` or any band gain is
    /// `NaN` or infinite.
    pub fn from_input(enabled: bool, preamp: f32, gains: &[f32]) -> Result<Self, String> {
        if gains.len() != BAND_COUNT {
            return Err(format!("Expected {BAND_COUNT} EQ bands, got {}", gains.len()));
        }
        if !preamp.is_finite() {
            return Err("EQ preamp must be finite".into());
        }
        let mut clamped = [0.0_f32; BAND_COUNT];
        for (i, &g) in gains.iter().enumerate() {
            if !g.is_finite() {
                return Err(format!("EQ band {i} gain must be finite"));
            }
            clamped[i] = g.clamp(MIN_GAIN_DB, MAX_GAIN_DB);
        }
        Ok(Self {
            enabled,
            preamp: preamp.clamp(MIN_PREAMP_DB, MAX_PREAMP_DB),
            gains: clamped,
        })
    }
}

/// Shared equalizer settings updated from Tauri commands and read lock-free on the audio thread.
///
/// Uses a seqlock (`version` is odd while a write is in progress, even when stable) so the audio
/// thread never locks a mutex and never observes a half-written band array.
pub struct EqState {
    /// Serializes writers only; never touched by the audio callback.
    write_lock: Mutex<()>,
    /// Even = consistent snapshot, odd = write in progress.
    version: AtomicU64,
    enabled: AtomicBool,
    preamp_bits: AtomicU32,
    gains_bits: [AtomicU32; BAND_COUNT],
}

impl Default for EqState {
    fn default() -> Self {
        Self::new()
    }
}

impl EqState {
    /// Creates a flat, disabled equalizer state.
    pub fn new() -> Self {
        Self {
            write_lock: Mutex::new(()),
            version: AtomicU64::new(0),
            enabled: AtomicBool::new(false),
            preamp_bits: AtomicU32::new(0.0_f32.to_bits()),
            gains_bits: std::array::from_fn(|_| AtomicU32::new(0.0_f32.to_bits())),
        }
    }

    /// Publishes new equalizer parameters for every active and staged [`EqSource`].
    pub fn update(&self, params: EqParams) {
        let _guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        let v = self.version.load(Ordering::Relaxed);
        // mark write in progress (odd) before modifying fields
        self.version.store(v.wrapping_add(1), Ordering::Relaxed);
        // keeps the field writes below from being seen before the odd version on ARM
        std::sync::atomic::fence(Ordering::Release);
        self.enabled.store(params.enabled, Ordering::Relaxed);
        self.preamp_bits.store(params.preamp.to_bits(), Ordering::Relaxed);
        for (slot, &g) in self.gains_bits.iter().zip(params.gains.iter()) {
            slot.store(g.to_bits(), Ordering::Relaxed);
        }
        // mark snapshot stable (even) so readers see all 10 bands together
        self.version.store(v.wrapping_add(2), Ordering::Release);
    }

    /// Reads the current snapshot synchronously, retrying only while a writer is mid-update.
    pub fn read_blocking(&self) -> (u64, EqParams) {
        loop {
            let v1 = self.version.load(Ordering::Acquire);
            if v1 & 1 == 1 {
                std::hint::spin_loop();
                continue;
            }
            let params = self.load_fields();
            std::sync::atomic::fence(Ordering::Acquire);
            let v2 = self.version.load(Ordering::Relaxed);
            if v1 == v2 {
                return (v1, params);
            }
        }
    }

    /// Non-blocking read for the audio callback: returns `Some` only when `version` advanced past
    /// `seen_version` and the snapshot was read consistently.
    fn try_read(&self, seen_version: &mut u64) -> Option<EqParams> {
        let v1 = self.version.load(Ordering::Acquire);
        if v1 == *seen_version || (v1 & 1 == 1) {
            return None;
        }
        let params = self.load_fields();
        std::sync::atomic::fence(Ordering::Acquire);
        let v2 = self.version.load(Ordering::Relaxed);
        if v1 == v2 {
            *seen_version = v1;
            Some(params)
        } else {
            None
        }
    }

    fn load_fields(&self) -> EqParams {
        let enabled = self.enabled.load(Ordering::Relaxed);
        let preamp = f32::from_bits(self.preamp_bits.load(Ordering::Relaxed));
        let gains = std::array::from_fn(|i| f32::from_bits(self.gains_bits[i].load(Ordering::Relaxed)));
        EqParams { enabled, preamp, gains }
    }
}

/// Normalized biquad filter coefficients (`a0 = 1`).
#[derive(Clone, Copy, Debug, PartialEq)]
struct Coeffs {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
}

impl Coeffs {
    /// Unity passthrough filter (`y[n] = x[n]`).
    const IDENTITY: Self = Self {
        b0: 1.0,
        b1: 0.0,
        b2: 0.0,
        a1: 0.0,
        a2: 0.0,
    };

    /// Zero step used when not ramping.
    const ZERO: Self = Self {
        b0: 0.0,
        b1: 0.0,
        b2: 0.0,
        a1: 0.0,
        a2: 0.0,
    };

    /// Audio EQ Cookbook peaking filter at `freq_hz` for `sample_rate`.
    ///
    /// Returns [`Self::IDENTITY`] when gain is negligible or the band is at or above Nyquist.
    fn peaking(freq_hz: f64, sample_rate: u32, gain_db: f64) -> Self {
        let fs = sample_rate as f64;
        if gain_db.abs() < 1e-6 || freq_hz <= 0.0 || fs <= 0.0 || freq_hz >= fs * 0.5 {
            return Self::IDENTITY;
        }
        let a = 10.0_f64.powf(gain_db / 40.0);
        let w0 = std::f64::consts::TAU * freq_hz / fs;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / (2.0 * Q);

        let b0 = 1.0 + alpha * a;
        let b1 = -2.0 * cos_w0;
        let b2 = 1.0 - alpha * a;
        let a0 = 1.0 + alpha / a;
        let a1 = -2.0 * cos_w0;
        let a2 = 1.0 - alpha / a;
        let inv_a0 = 1.0 / a0;

        Self {
            b0: b0 * inv_a0,
            b1: b1 * inv_a0,
            b2: b2 * inv_a0,
            a1: a1 * inv_a0,
            a2: a2 * inv_a0,
        }
    }

    #[inline]
    fn is_identity(&self) -> bool {
        self.b0 == 1.0 && self.b1 == 0.0 && self.b2 == 0.0 && self.a1 == 0.0 && self.a2 == 0.0
    }

    fn step_toward(self, target: Self, steps: f64) -> Self {
        let inv = 1.0 / steps;
        Self {
            b0: (target.b0 - self.b0) * inv,
            b1: (target.b1 - self.b1) * inv,
            b2: (target.b2 - self.b2) * inv,
            a1: (target.a1 - self.a1) * inv,
            a2: (target.a2 - self.a2) * inv,
        }
    }

    #[inline]
    fn add_assign(&mut self, step: Self) {
        self.b0 += step.b0;
        self.b1 += step.b1;
        self.b2 += step.b2;
        self.a1 += step.a1;
        self.a2 += step.a2;
    }
}

/// Transposed Direct Form II delay registers for one biquad band on one channel.
#[derive(Clone, Copy, Debug, Default)]
struct BandState {
    z1: f64,
    z2: f64,
}

impl BandState {
    #[inline]
    fn process(&mut self, x: f64, c: &Coeffs) -> f64 {
        let y = c.b0 * x + self.z1;
        let z1 = c.b1 * x - c.a1 * y + self.z2;
        let z2 = c.b2 * x - c.a2 * y;
        // flush tiny sub-threshold tails to avoid denormal slowdowns during silence
        self.z1 = if z1.abs() < 1e-30 { 0.0 } else { z1 };
        self.z2 = if z2.abs() < 1e-30 { 0.0 } else { z2 };
        y
    }
}

fn db_to_linear(db: f64) -> f64 {
    10.0_f64.powf(db / 20.0)
}

fn coeffs_for(params: &EqParams, sample_rate: u32) -> ([Coeffs; BAND_COUNT], f64) {
    if !params.enabled {
        return ([Coeffs::IDENTITY; BAND_COUNT], 1.0);
    }
    let coeffs = std::array::from_fn(|i| Coeffs::peaking(BAND_FREQS[i], sample_rate, params.gains[i] as f64));
    (coeffs, db_to_linear(params.preamp as f64))
}

/// A [`rodio::Source`] wrapper that applies the 10-band equalizer in [`EqState`].
pub struct EqSource<S> {
    input: S,
    state: Arc<EqState>,
    seen_version: u64,
    params: EqParams,
    sample_rate: u32,
    channels: usize,
    chan_idx: usize,
    span_dirty: bool,
    poll_countdown: u32,
    bypass_active: bool,
    cur_coeffs: [Coeffs; BAND_COUNT],
    target_coeffs: [Coeffs; BAND_COUNT],
    step_coeffs: [Coeffs; BAND_COUNT],
    cur_preamp: f64,
    target_preamp: f64,
    step_preamp: f64,
    ramp_frames: u32,
    states: [[BandState; BAND_COUNT]; MAX_CHANNELS],
    /// The frame being summed to mono for the visualizer.
    mix: f32,
    /// When `Some` and `false`, skips pushing to `spectrum::LOCAL` (used on an outgoing crossfade
    /// track so two tracks never interleave samples into the single visualizer ring).
    spectrum_gate: Option<Arc<AtomicBool>>,
}

impl<S: rodio::Source> EqSource<S> {
    /// Wraps `input` with an equalizer driven by `state`.
    pub fn new(input: S, state: Arc<EqState>) -> Self {
        let (seen_version, params) = state.read_blocking();
        let sample_rate = input.sample_rate().get();
        let channels = (input.channels().get() as usize).max(1);
        let (target_coeffs, target_preamp) = coeffs_for(&params, sample_rate);
        let bypass_active = !params.enabled;
        Self {
            input,
            state,
            seen_version,
            params,
            sample_rate,
            channels,
            chan_idx: 0,
            span_dirty: false,
            poll_countdown: POLL_INTERVAL_FRAMES,
            bypass_active,
            cur_coeffs: target_coeffs,
            target_coeffs,
            step_coeffs: [Coeffs::ZERO; BAND_COUNT],
            cur_preamp: target_preamp,
            target_preamp,
            step_preamp: 0.0,
            ramp_frames: 0,
            states: [[BandState::default(); BAND_COUNT]; MAX_CHANNELS],
            mix: 0.0,
            spectrum_gate: None,
        }
    }

    /// Attaches an atomic gate that can silence visualizer pushes for this source.
    pub fn with_spectrum_gate(mut self, gate: Arc<AtomicBool>) -> Self {
        self.spectrum_gate = Some(gate);
        self
    }

    fn reset_states(&mut self) {
        self.states = [[BandState::default(); BAND_COUNT]; MAX_CHANNELS];
    }

    fn on_format_change(&mut self, sample_rate: u32, channels: usize) {
        self.sample_rate = sample_rate;
        self.channels = channels.max(1);
        self.chan_idx = 0;
        self.reset_states();
        let (target_coeffs, target_preamp) = coeffs_for(&self.params, sample_rate);
        self.cur_coeffs = target_coeffs;
        self.target_coeffs = target_coeffs;
        self.step_coeffs = [Coeffs::ZERO; BAND_COUNT];
        self.cur_preamp = target_preamp;
        self.target_preamp = target_preamp;
        self.step_preamp = 0.0;
        self.ramp_frames = 0;
        self.bypass_active = !self.params.enabled;
    }

    fn poll_params(&mut self) {
        let Some(new_params) = self.state.try_read(&mut self.seen_version) else {
            return;
        };
        let (new_coeffs, new_preamp) = coeffs_for(&new_params, self.sample_rate);
        if self.bypass_active && !new_params.enabled {
            self.params = new_params;
            return;
        }
        if self.bypass_active && new_params.enabled {
            // start ramping from unity with empty state so the first sample matches the input
            self.reset_states();
            self.cur_coeffs = [Coeffs::IDENTITY; BAND_COUNT];
            self.cur_preamp = 1.0;
            self.bypass_active = false;
        }
        // ~10 ms linear interpolation keeps every intermediate biquad inside the stability triangle
        let ramp = (self.sample_rate / 100).max(1);
        let steps = ramp as f64;
        for i in 0..BAND_COUNT {
            self.step_coeffs[i] = self.cur_coeffs[i].step_toward(new_coeffs[i], steps);
        }
        self.step_preamp = (new_preamp - self.cur_preamp) / steps;
        self.target_coeffs = new_coeffs;
        self.target_preamp = new_preamp;
        self.ramp_frames = ramp;
        self.params = new_params;
    }

    #[inline]
    fn advance_ramp(&mut self) {
        for i in 0..BAND_COUNT {
            self.cur_coeffs[i].add_assign(self.step_coeffs[i]);
        }
        self.cur_preamp += self.step_preamp;
        self.ramp_frames -= 1;
        if self.ramp_frames == 0 {
            self.cur_coeffs = self.target_coeffs;
            self.cur_preamp = self.target_preamp;
            self.step_coeffs = [Coeffs::ZERO; BAND_COUNT];
            self.step_preamp = 0.0;
            if !self.params.enabled {
                self.bypass_active = true;
                self.reset_states();
            }
        }
    }
}

impl<S: rodio::Source> EqSource<S> {
    #[inline]
    fn filtered(&mut self) -> Option<rodio::Sample> {
        let last_in_span = self.input.current_span_len() == Some(1);
        let sample = self.input.next()?;

        if self.span_dirty || self.chan_idx == 0 {
            let sr = self.input.sample_rate().get();
            let ch = (self.input.channels().get() as usize).max(1);
            if sr != self.sample_rate || ch != self.channels {
                self.on_format_change(sr, ch);
            }
            self.span_dirty = false;
        }
        if last_in_span {
            self.span_dirty = true;
        }

        if self.chan_idx == 0 {
            if self.poll_countdown == 0 {
                self.poll_countdown = POLL_INTERVAL_FRAMES;
                self.poll_params();
            } else {
                self.poll_countdown -= 1;
            }
            if self.ramp_frames > 0 {
                self.advance_ramp();
            }
        }

        let ch = self.chan_idx;
        self.chan_idx += 1;
        if self.chan_idx >= self.channels {
            self.chan_idx = 0;
        }

        if self.bypass_active || ch >= MAX_CHANNELS {
            return Some(sample);
        }

        let mut x = (sample as f64) * self.cur_preamp;
        let band_states = &mut self.states[ch];
        for i in 0..BAND_COUNT {
            let c = &self.cur_coeffs[i];
            let st = &mut band_states[i];
            if c.is_identity() && st.z1 == 0.0 && st.z2 == 0.0 {
                continue;
            }
            x = st.process(x, c);
        }
        Some(x as f32)
    }
}

impl<S: rodio::Source> Iterator for EqSource<S> {
    type Item = rodio::Sample;

    #[inline]
    fn next(&mut self) -> Option<Self::Item> {
        let sample = self.filtered()?;
        if spectrum::ON.load(Ordering::Relaxed)
            && self.spectrum_gate.as_ref().is_none_or(|g| g.load(Ordering::Relaxed))
        {
            self.mix += sample;
            // the frame is complete
            if self.chan_idx == 0 {
                spectrum::LOCAL.push(self.mix / self.channels as f32, self.sample_rate);
                self.mix = 0.0;
            }
        }
        Some(sample)
    }

    #[inline]
    fn size_hint(&self) -> (usize, Option<usize>) {
        self.input.size_hint()
    }
}

impl<S: rodio::Source> rodio::Source for EqSource<S> {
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

    fn try_seek(&mut self, pos: Duration) -> Result<(), rodio::source::SeekError> {
        self.input.try_seek(pos)?;
        // drop pre-seek delay energy so the jump does not ring into the new spot
        self.reset_states();
        self.chan_idx = 0;
        self.span_dirty = true;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rodio::buffer::SamplesBuffer;
    use rodio::math::nz;
    use rodio::Source;

    fn sine(sample_rate: u32, hz: f64, frames: usize, amp: f32) -> Vec<f32> {
        (0..frames)
            .map(|i| ((i as f64 / sample_rate as f64 * hz * std::f64::consts::TAU).sin() as f32) * amp)
            .collect()
    }

    fn rms(samples: &[f32]) -> f64 {
        let sum: f64 = samples.iter().map(|&s| (s as f64) * (s as f64)).sum();
        (sum / samples.len() as f64).sqrt()
    }

    fn db_gain(input: &[f32], output: &[f32]) -> f64 {
        20.0 * (rms(output) / rms(input)).log10()
    }

    #[test]
    fn disabled_eq_is_bit_identical() {
        let state = Arc::new(EqState::new());
        // even with non-zero gains stored, disabled must pass every bit untouched
        state.update(EqParams::from_input(false, -6.0, &[12.0; BAND_COUNT]).unwrap());
        let samples = vec![0.0_f32, -0.0_f32, 0.12345678, -0.9876543, 1.0, -1.0, 1e-30, -1e-30];
        let src = EqSource::new(SamplesBuffer::new(nz!(2), nz!(48_000), samples.clone()), state);
        let out: Vec<f32> = src.collect();
        assert_eq!(out.len(), samples.len());
        for (a, b) in samples.iter().zip(out.iter()) {
            assert_eq!(a.to_bits(), b.to_bits(), "expected bit-identical sample");
        }
    }

    #[test]
    fn peaking_band_boosts_target_frequency_and_leaves_distant_tone_flat() {
        let state = Arc::new(EqState::new());
        let mut gains = [0.0_f32; BAND_COUNT];
        // band 5 is 1000 Hz
        gains[5] = 6.0;
        state.update(EqParams::from_input(true, 0.0, &gains).unwrap());

        for &sr in &[44_100_u32, 96_000_u32] {
            let sr_nz = std::num::NonZeroU32::new(sr).unwrap();
            let frames = sr as usize / 2;
            let skip = frames / 2;

            let tone_1k = sine(sr, 1000.0, frames, 0.25);
            let out_1k: Vec<f32> = EqSource::new(SamplesBuffer::new(nz!(1), sr_nz, tone_1k.clone()), Arc::clone(&state)).collect();
            let gain_1k = db_gain(&tone_1k[skip..], &out_1k[skip..]);
            assert!((gain_1k - 6.0).abs() < 0.2, "sr={sr} 1kHz gain was {gain_1k:.3} dB");

            let tone_100 = sine(sr, 100.0, frames, 0.25);
            let out_100: Vec<f32> = EqSource::new(SamplesBuffer::new(nz!(1), sr_nz, tone_100.clone()), Arc::clone(&state)).collect();
            let gain_100 = db_gain(&tone_100[skip..], &out_100[skip..]);
            assert!(gain_100.abs() < 0.5, "sr={sr} 100Hz gain drifted to {gain_100:.3} dB");

            let tone_8k = sine(sr, 8000.0, frames, 0.25);
            let out_8k: Vec<f32> = EqSource::new(SamplesBuffer::new(nz!(1), sr_nz, tone_8k.clone()), Arc::clone(&state)).collect();
            let gain_8k = db_gain(&tone_8k[skip..], &out_8k[skip..]);
            assert!(gain_8k.abs() < 0.5, "sr={sr} 8kHz gain drifted to {gain_8k:.3} dB");
        }
    }

    #[test]
    fn extreme_gains_produce_no_nan() {
        let state = Arc::new(EqState::new());
        let input = sine(48_000, 440.0, 4800, 0.9);
        for gains in [[12.0; BAND_COUNT], [-12.0; BAND_COUNT], [100.0; BAND_COUNT], [-100.0; BAND_COUNT]] {
            state.update(EqParams::from_input(true, 12.0, &gains).unwrap());
            let out: Vec<f32> = EqSource::new(SamplesBuffer::new(nz!(1), nz!(48_000), input.clone()), Arc::clone(&state)).collect();
            assert!(out.iter().all(|s| s.is_finite()), "non-finite output with gains {gains:?}");
        }
    }

    #[test]
    fn rejects_wrong_length_and_non_finite_inputs() {
        assert!(EqParams::from_input(true, 0.0, &[0.0; 9]).is_err());
        assert!(EqParams::from_input(true, 0.0, &[0.0; 11]).is_err());
        assert!(EqParams::from_input(true, f32::NAN, &[0.0; BAND_COUNT]).is_err());
        assert!(EqParams::from_input(true, f32::INFINITY, &[0.0; BAND_COUNT]).is_err());
        let mut bad = [0.0; BAND_COUNT];
        bad[3] = f32::NEG_INFINITY;
        assert!(EqParams::from_input(true, 0.0, &bad).is_err());
        bad[3] = f32::NAN;
        assert!(EqParams::from_input(true, 0.0, &bad).is_err());
    }

    #[test]
    fn skips_bands_at_or_above_nyquist() {
        let state = Arc::new(EqState::new());
        // at 16 kHz sample rate, Nyquist is 8 kHz so bands 8 (8 kHz) and 9 (16 kHz) must be skipped
        let mut gains = [0.0_f32; BAND_COUNT];
        gains[8] = 12.0;
        gains[9] = 12.0;
        state.update(EqParams::from_input(true, 0.0, &gains).unwrap());
        let input = sine(16_000, 1000.0, 2000, 0.5);
        let out: Vec<f32> = EqSource::new(SamplesBuffer::new(nz!(1), nz!(16_000), input.clone()), state).collect();
        assert!(out.iter().all(|s| s.is_finite()));
        for (a, b) in input.iter().zip(out.iter()) {
            assert!((a - b).abs() < 1e-6, "skipped bands altered sample: {a} vs {b}");
        }
    }

    #[test]
    fn handles_sample_rate_and_channel_change_between_spans() {
        let state = Arc::new(EqState::new());
        let mut gains = [0.0_f32; BAND_COUNT];
        gains[5] = 6.0;
        state.update(EqParams::from_input(true, 0.0, &gains).unwrap());

        let (tx, queue_out) = rodio::queue::queue(false);
        let span_a = sine(44_100, 1000.0, 8_820, 0.25);
        // stereo 96 kHz: 1 kHz on L, 100 Hz on R to also verify independent channel state
        let frames_b = 19_200;
        let l = sine(96_000, 1000.0, frames_b, 0.25);
        let r = sine(96_000, 100.0, frames_b, 0.25);
        let mut span_b = Vec::with_capacity(frames_b * 2);
        for i in 0..frames_b {
            span_b.push(l[i]);
            span_b.push(r[i]);
        }

        tx.append(SamplesBuffer::new(nz!(1), nz!(44_100), span_a.clone()));
        tx.append(SamplesBuffer::new(nz!(2), nz!(96_000), span_b));

        let out: Vec<f32> = EqSource::new(queue_out, state).collect();
        assert_eq!(out.len(), span_a.len() + frames_b * 2);

        let out_a = &out[..span_a.len()];
        let gain_a = db_gain(&span_a[4_000..], &out_a[4_000..]);
        assert!((gain_a - 6.0).abs() < 0.2, "span A gain was {gain_a:.3} dB");

        let out_b = &out[span_a.len()..];
        let out_l: Vec<f32> = out_b.iter().step_by(2).copied().collect();
        let out_r: Vec<f32> = out_b.iter().skip(1).step_by(2).copied().collect();
        let gain_l = db_gain(&l[10_000..], &out_l[10_000..]);
        let gain_r = db_gain(&r[10_000..], &out_r[10_000..]);
        assert!((gain_l - 6.0).abs() < 0.2, "span B left (1kHz) gain was {gain_l:.3} dB");
        assert!(gain_r.abs() < 0.5, "span B right (100Hz) gain was {gain_r:.3} dB");
    }

    #[test]
    fn live_update_ramps_smoothly_and_disable_returns_to_bit_identical() {
        let state = Arc::new(EqState::new());
        let mut gains = [0.0_f32; BAND_COUNT];
        gains[5] = 6.0;
        state.update(EqParams::from_input(true, 0.0, &gains).unwrap());

        let input = sine(48_000, 1000.0, 9_600, 0.25);
        let mut src = EqSource::new(SamplesBuffer::new(nz!(1), nz!(48_000), input.clone()), Arc::clone(&state));
        let mut out = Vec::with_capacity(input.len());

        // run 2000 samples with +6 dB, then switch off live and run the rest
        for _ in 0..2000 {
            out.push(src.next().unwrap());
        }
        state.update(EqParams::from_input(false, 0.0, &gains).unwrap());
        out.extend(src);

        // max step between adjacent samples of a 1 kHz sine at 48 kHz and amp 0.5 is ~0.065; a click would jump much more
        let max_diff = out.windows(2).map(|w| (w[1] - w[0]).abs()).fold(0.0_f32, f32::max);
        assert!(max_diff < 0.12, "live toggle caused a step of {max_diff}");

        // after the ~10 ms ramp (480 frames) + poll interval (32), output must be bit-identical to input
        for i in 3000..input.len() {
            assert_eq!(out[i].to_bits(), input[i].to_bits(), "sample {i} not bit-identical after disable");
        }
    }

    #[test]
    fn seek_succeeds_and_clears_filter_state() {
        let state = Arc::new(EqState::new());
        let mut gains = [0.0_f32; BAND_COUNT];
        gains[5] = 12.0;
        state.update(EqParams::from_input(true, 0.0, &gains).unwrap());

        let input = sine(48_000, 1000.0, 48_000, 0.5);
        let mut src = EqSource::new(SamplesBuffer::new(nz!(1), nz!(48_000), input), state);
        for _ in 0..500 {
            let _ = src.next();
        }
        assert!(src.states[0][5].z1 != 0.0 || src.states[0][5].z2 != 0.0);
        src.try_seek(Duration::from_millis(200)).unwrap();
        assert_eq!(src.states[0][5].z1, 0.0);
        assert_eq!(src.states[0][5].z2, 0.0);
    }
}
