//! Visualizer levels: 32 bands of what is playing, sent to the windows that ask.
//!
//! Local files are read in the source chain, after the equalizer ([`LOCAL`]). Apple Music songs
//! play in the Music app, so on macOS 14.2+ a Core Audio process tap reads Music's sound. Samples
//! stay in two short memory rings; only the band levels leave this module.

use crate::{ActiveEngine, Audio};
use std::collections::BTreeSet;
use std::f32::consts::TAU;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, EventTarget, Listener, Manager};

const BANDS: usize = 32;
const FFT: usize = 4096;
const RING: usize = 2 * FFT;
const TICK: Duration = Duration::from_millis(33);
/// A paused Apple song keeps its tap this long.
const PAUSE_KEEP: Duration = Duration::from_secs(5);
/// Exact zeros this long from a playing, audible Apple song: probably no permission.
const NO_SOUND_AFTER: Duration = Duration::from_secs(3);

/// Set while local samples are wanted. The audio thread's only check when the visualizer is off.
pub static ON: AtomicBool = AtomicBool::new(false);
/// The local player's last mono samples.
pub static LOCAL: Ring = Ring::new();
/// Music's last mono samples.
static APPLE: Ring = Ring::new();
/// The last `state_changed` event said "playing".
static PLAYING: AtomicBool = AtomicBool::new(false);
static SHARED: Mutex<Shared> = Mutex::new(Shared { windows: BTreeSet::new(), running: false, status: "idle" });

/// The last [`RING`] samples of one writer. Nothing locks or allocates.
pub struct Ring {
    data: [AtomicU32; RING],
    written: AtomicUsize,
    rate: AtomicU32,
}

impl Ring {
    const fn new() -> Self {
        Self {
            data: [const { AtomicU32::new(0) }; RING],
            written: AtomicUsize::new(0),
            rate: AtomicU32::new(48_000),
        }
    }

    pub fn push(&self, sample: f32, rate: u32) {
        let at = self.written.load(Ordering::Relaxed);
        self.data[at % RING].store(sample.to_bits(), Ordering::Relaxed);
        self.rate.store(rate, Ordering::Relaxed);
        self.written.store(at.wrapping_add(1), Ordering::Release);
    }

    /// Copies the newest samples, oldest first; returns the write count and the sample rate.
    fn latest(&self, out: &mut [f32; FFT]) -> (usize, u32) {
        let written = self.written.load(Ordering::Acquire);
        for (i, s) in out.iter_mut().enumerate() {
            let at = written.wrapping_sub(FFT).wrapping_add(i) % RING;
            *s = f32::from_bits(self.data[at].load(Ordering::Relaxed));
        }
        (written, self.rate.load(Ordering::Relaxed))
    }
}

/// In-place radix-2 FFT; the length is a power of two.
fn fft(re: &mut [f32], im: &mut [f32]) {
    let n = re.len();
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= n {
        for k in 0..len / 2 {
            let (sin, cos) = (-TAU * k as f32 / len as f32).sin_cos();
            for a in (k..n).step_by(len) {
                let b = a + len / 2;
                let (tr, ti) = (re[b] * cos - im[b] * sin, re[b] * sin + im[b] * cos);
                (re[b], im[b]) = (re[a] - tr, im[a] - ti);
                (re[a], im[a]) = (re[a] + tr, im[a] + ti);
            }
        }
        len <<= 1;
    }
}

/// The strongest bin of each band in dB, low to high, log spaced 40 Hz to 16 kHz. A full-scale
/// sine is about 0 dB.
fn band_db(samples: &[f32; FFT], rate: u32) -> [f32; BANDS] {
    let mut re: Vec<f32> = samples
        .iter()
        .enumerate()
        .map(|(i, s)| s * (0.5 - 0.5 * (TAU * i as f32 / FFT as f32).cos()))
        .collect();
    let mut im = vec![0.0; FFT];
    fft(&mut re, &mut im);
    let bin = |edge: usize| (40.0 * 400f32.powf(edge as f32 / BANDS as f32) * FFT as f32 / rate as f32).round() as usize;
    std::array::from_fn(|band| {
        let lo = bin(band).min(FFT / 2 - 1);
        let hi = bin(band + 1).clamp(lo + 1, FFT / 2);
        let peak = (lo..hi).map(|k| re[k].hypot(im[k])).fold(0.0, f32::max);
        20.0 * (peak / (FFT / 4) as f32).max(1e-9).log10()
    })
}

/// Slow automatic gain: the top of the picture follows the loudest band, up at once and down
/// 3 dB a second, so a low volume still fills it.
struct Gain(f32);

const GATE_DB: f32 = -90.0;

impl Gain {
    fn levels(&mut self, db: [f32; BANDS]) -> [u8; BANDS] {
        let peak = db.iter().copied().fold(f32::MIN, f32::max);
        // silence stays dark. The gate is very low: a tap gets the sound after Music's volume
        if peak < GATE_DB {
            return [0; BANDS];
        }
        self.0 = peak.max(self.0 - 0.1);
        db.map(|d| (((d - self.0) / 48.0 + 1.0).clamp(0.0, 1.0) * 255.0) as u8)
    }
}

fn status(apple: bool, supported: bool, playing: bool, volume: f32, silent: Duration) -> &'static str {
    match () {
        () if apple && !supported => "unsupported",
        () if !playing => "idle",
        () if apple && volume > 0.0 && silent >= NO_SOUND_AFTER => "no-sound",
        () => "live",
    }
}

struct Shared {
    /// Labels of the windows that want levels.
    windows: BTreeSet<String>,
    /// The worker thread exists.
    running: bool,
    status: &'static str,
}

impl Shared {
    /// Records what a window wants; `true` means the worker must be started.
    fn ask(&mut self, label: &str, on: bool) -> bool {
        if !on {
            self.windows.remove(label);
            return false;
        }
        self.windows.insert(label.to_owned());
        if self.running {
            return false;
        }
        (self.running, self.status) = (true, "idle");
        true
    }
}

/// Called once at start, before anything can play.
pub fn init(app: &AppHandle) {
    app.listen_any("state_changed", |e| PLAYING.store(e.payload() == "\"playing\"", Ordering::Relaxed));
}

/// Stops the worker and waits shortly for it, so the tap is gone before the app is.
pub fn shutdown() {
    SHARED.lock().unwrap().windows.clear();
    for _ in 0..50 {
        if !SHARED.lock().unwrap().running {
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn route(app: &AppHandle) -> (bool, f32) {
    let audio = app.state::<Audio>();
    let r = audio.router.lock().unwrap();
    (r.active == ActiveEngine::Apple, r.volume)
}

/// **Command.** Turns the visualizer on or off for the calling window and returns the status:
/// `"live"`, `"idle"`, `"no-sound"` or `"unsupported"`. Later changes arrive as
/// `visualizer_status` events, and the levels as `spectrum` events.
#[tauri::command]
pub fn set_visualizer(on: bool, window: tauri::WebviewWindow) -> String {
    let app = window.app_handle().clone();
    let (apple, _) = route(&app);
    let mut shared = SHARED.lock().unwrap();
    let start = shared.ask(window.label(), on);
    let now = match () {
        () if !on => "idle",
        () if apple && !tap::supported() => "unsupported",
        () => shared.status,
    };
    drop(shared);
    if start {
        std::thread::spawn(move || run(app));
    }
    now.to_owned()
}

/// The tap, behind a lock of its own: macOS can hold a Core Audio call until the user answers the
/// permission question, so only a side thread may wait on it. The worker only tries the lock.
static TAP: Mutex<Option<tap::Tap>> = Mutex::new(None);

fn drop_tap() {
    if let Ok(mut tap) = TAP.try_lock() {
        *tap = None;
    }
}

/// Builds the tap, or builds it again after Music or the output device changed.
fn refresh_tap() {
    // a busy lock is an earlier call that is still waiting
    if TAP.try_lock().is_err() {
        return;
    }
    std::thread::spawn(|| {
        let mut tap = TAP.lock().unwrap();
        tap::refresh(&mut tap);
        // turned off while this waited
        if SHARED.lock().unwrap().windows.is_empty() {
            *tap = None;
        }
    });
}

/// The worker: lives while a window wants levels.
fn run(app: AppHandle) {
    let mut gain = Gain(GATE_DB);
    let mut samples = [0.0; FFT];
    let long_ago = Instant::now().checked_sub(PAUSE_KEEP).unwrap_or_else(Instant::now);
    let (mut was_apple, mut seen) = (false, 0);
    let (mut advanced, mut played, mut checked, mut heard) = (long_ago, long_ago, long_ago, Instant::now());
    let mut lit = false;
    let (mut pruned, mut next) = (long_ago, Instant::now());
    loop {
        let now = Instant::now();
        let targets: Vec<String> = {
            let mut shared = SHARED.lock().unwrap();
            // a window lookup is not free in Tauri, so closed windows are found twice a second
            if now - pruned >= Duration::from_millis(500) {
                pruned = now;
                shared.windows.retain(|label| app.get_webview_window(label).is_some());
            }
            shared.windows.iter().cloned().collect()
        };
        if targets.is_empty() {
            // destroyed before `running` clears, so a new worker never meets this tap
            drop_tap();
            let mut shared = SHARED.lock().unwrap();
            if !shared.windows.is_empty() {
                continue;
            }
            ON.store(false, Ordering::Relaxed);
            shared.running = false;
            return;
        }

        let (apple, volume) = route(&app);
        ON.store(!apple, Ordering::Relaxed);
        let playing = PLAYING.load(Ordering::Relaxed);
        if apple && playing {
            played = now;
        }
        if !(apple && (playing || now - played < PAUSE_KEEP)) {
            drop_tap();
        } else if now - checked >= Duration::from_millis(500) && (playing || TAP.try_lock().is_ok_and(|t| t.is_some())) {
            checked = now;
            refresh_tap();
        }

        let (written, rate) = if apple { &APPLE } else { &LOCAL }.latest(&mut samples);
        if apple != was_apple {
            (was_apple, seen, advanced, heard) = (apple, written, long_ago, now);
        }
        if written != seen {
            (seen, advanced) = (written, now);
        }
        // a local song plays while its samples keep coming; Music says itself
        let flowing = now - advanced < Duration::from_millis(150);
        let active = if apple { playing } else { flowing };
        let sound = active && flowing && samples.iter().any(|&s| s != 0.0);
        if sound || !active {
            heard = now;
        }

        let frame = if sound { gain.levels(band_db(&samples, rate)) } else { [0; BANDS] };
        // one frame of zeros after the last picture, then nothing
        if lit || frame != [0; BANDS] {
            lit = frame != [0; BANDS];
            for label in &targets {
                let _ = app.emit_to(EventTarget::webview_window(label), "spectrum", frame);
            }
        }

        let state = status(apple, tap::supported(), active, volume, now - heard);
        let changed = std::mem::replace(&mut SHARED.lock().unwrap().status, state) != state;
        if changed {
            for label in &targets {
                let _ = app.emit_to(EventTarget::webview_window(label), "visualizer_status", state);
            }
        }
        // by deadline: a plain sleep overshoots and gives fewer than 30 frames a second
        // a slow tick while nothing plays; under the 150 ms that counts as flowing
        let tick = if active || lit { TICK } else { TICK * 4 };
        next = (next + tick).max(Instant::now());
        std::thread::sleep(next.saturating_duration_since(Instant::now()));
    }
}

#[cfg(not(target_os = "macos"))]
mod tap {
    pub struct Tap;
    pub fn supported() -> bool {
        false
    }
    pub fn refresh(_: &mut Option<Tap>) {}
}

/// The process tap on Music: a tap object, a private aggregate device that reads it, and its IO
/// proc. Unmuted, so what the user hears does not change, and the output device is not touched.
#[cfg(target_os = "macos")]
mod tap {
    use super::APPLE;
    use objc2::rc::{autoreleasepool, Allocated, Retained};
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::msg_send;
    use objc2_app_kit::NSRunningApplication;
    use objc2_core_audio::*;
    use objc2_core_audio_types::{AudioBuffer, AudioBufferList, AudioStreamBasicDescription, AudioTimeStamp};
    use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString};
    use std::ffi::{c_char, c_void, CStr};
    use std::ptr::NonNull;
    use std::sync::atomic::Ordering;

    type CreateTap = unsafe extern "C" fn(*const AnyObject, *mut AudioObjectID) -> i32;
    type DestroyTap = unsafe extern "C" fn(AudioObjectID) -> i32;

    extern "C" {
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    }

    /// The tap calls, looked up at run time: linking them would stop the app from starting on a
    /// macOS older than 14.2.
    fn api() -> Option<(CreateTap, DestroyTap)> {
        const RTLD_DEFAULT: *mut c_void = -2isize as *mut c_void;
        // SAFETY: the names are C strings, and the signatures are those of AudioHardwareTapping.h
        unsafe {
            let create = dlsym(RTLD_DEFAULT, c"AudioHardwareCreateProcessTap".as_ptr());
            let destroy = dlsym(RTLD_DEFAULT, c"AudioHardwareDestroyProcessTap".as_ptr());
            if create.is_null() || destroy.is_null() {
                return None;
            }
            Some((std::mem::transmute::<*mut c_void, CreateTap>(create), std::mem::transmute::<*mut c_void, DestroyTap>(destroy)))
        }
    }

    pub fn supported() -> bool {
        api().is_some() && AnyClass::get(c"CATapDescription").is_some()
    }

    /// Builds, keeps or drops the tap so that it matches the running Music app and the current
    /// output device.
    pub fn refresh(tap: &mut Option<Tap>) {
        let target = music_pid().zip(get::<u32, ()>(
            kAudioObjectSystemObject as u32,
            kAudioHardwarePropertyDefaultOutputDevice,
            None,
        ));
        if tap.as_ref().map(|t| t.target) != target {
            *tap = None;
            *tap = target.and_then(Tap::new);
        }
    }

    fn music_pid() -> Option<i32> {
        autoreleasepool(|_| {
            let id = NSString::from_str("com.apple.Music");
            let apps = NSRunningApplication::runningApplicationsWithBundleIdentifier(&id);
            // SAFETY: `processIdentifier` returns a pid_t
            apps.firstObject().map(|app| unsafe { msg_send![&*app, processIdentifier] })
        })
    }

    /// One fixed-size property of an audio object. `T` must be plain data.
    fn get<T: Copy, Q>(object: AudioObjectID, selector: u32, qualifier: Option<&Q>) -> Option<T> {
        let mut address = AudioObjectPropertyAddress {
            mSelector: selector,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain,
        };
        let mut value = std::mem::MaybeUninit::<T>::zeroed();
        let mut size = size_of::<T>() as u32;
        // SAFETY: every pointer is valid for the size passed with it
        let status = unsafe {
            AudioObjectGetPropertyData(
                object,
                NonNull::from(&mut address),
                qualifier.map_or(0, |_| size_of::<Q>() as u32),
                qualifier.map_or(std::ptr::null(), |q| (q as *const Q).cast()),
                NonNull::from(&mut size),
                NonNull::new(value.as_mut_ptr())?.cast(),
            )
        };
        // SAFETY: zeroed, then filled by Core Audio
        (status == 0).then(|| unsafe { value.assume_init() })
    }

    fn dict(pairs: &[(&CStr, &AnyObject)]) -> Retained<NSDictionary<NSString, AnyObject>> {
        let keys: Vec<_> = pairs.iter().map(|(k, _)| NSString::from_str(&k.to_string_lossy())).collect();
        let keys: Vec<&NSString> = keys.iter().map(|k| &**k).collect();
        let values: Vec<&AnyObject> = pairs.iter().map(|(_, v)| *v).collect();
        NSDictionary::from_slices(&keys, &values)
    }

    /// A running tap; dropping it removes everything it made.
    pub struct Tap {
        /// Music's pid and the output device it was built for.
        target: (i32, u32),
        tap: AudioObjectID,
        device: AudioObjectID,
        proc_id: AudioDeviceIOProcID,
    }

    impl Tap {
        /// `None` when a step fails (Music has made no sound yet, or the system refuses).
        fn new(target: (i32, u32)) -> Option<Self> {
            let (create, _) = api()?;
            let class = AnyClass::get(c"CATapDescription")?;
            let process: AudioObjectID = get(
                kAudioObjectSystemObject as u32,
                kAudioHardwarePropertyTranslatePIDToProcessObject,
                Some(&target.0),
            )
            .filter(|&p| p != 0)?;
            let mut made = Self { target, tap: 0, device: 0, proc_id: None };
            autoreleasepool(|_| {
                let processes = NSArray::from_retained_slice(&[NSNumber::new_u32(process)]);
                let name = NSString::from_str("Plinth visualizer");
                // SAFETY: the selectors and types are CATapDescription's
                let (description, uid) = unsafe {
                    let blank: Allocated<AnyObject> = msg_send![class, alloc];
                    let d: Retained<AnyObject> = msg_send![blank, initStereoMixdownOfProcesses: &*processes];
                    let _: () = msg_send![&*d, setName: &*name];
                    let _: () = msg_send![&*d, setPrivate: Bool::YES];
                    // CATapUnmuted: Music keeps playing to its device
                    let _: () = msg_send![&*d, setMuteBehavior: 0isize];
                    let uuid: Retained<AnyObject> = msg_send![&*d, UUID];
                    let uid: Retained<NSString> = msg_send![&*uuid, UUIDString];
                    (d, uid)
                };
                // SAFETY: a CATapDescription and a valid out pointer
                if unsafe { create(Retained::as_ptr(&description), &mut made.tap) } != 0 {
                    return None;
                }
                let format: AudioStreamBasicDescription = get::<_, ()>(made.tap, kAudioTapPropertyFormat, None)?;
                // 'lpcm' with the float flag; the IO proc reads f32
                if format.mFormatID != 0x6c70_636d || format.mFormatFlags & 1 == 0 || format.mBitsPerChannel != 32 {
                    return None;
                }
                APPLE.rate.store(format.mSampleRate as u32, Ordering::Relaxed);

                let yes = NSNumber::new_bool(true);
                let sub_tap = dict(&[(kAudioSubTapUIDKey, &uid), (kAudioSubTapDriftCompensationKey, &yes)]);
                let taps = NSArray::from_retained_slice(&[sub_tap]);
                let device_uid = NSString::from_str(&format!("com.plinth.visualizer.{uid}"));
                let aggregate = dict(&[
                    (kAudioAggregateDeviceUIDKey, &device_uid),
                    (kAudioAggregateDeviceNameKey, &name),
                    (kAudioAggregateDeviceIsPrivateKey, &yes),
                    (kAudioAggregateDeviceTapListKey, &taps),
                ]);
                // SAFETY: NSDictionary is toll-free bridged to CFDictionary; the out pointers are
                // valid, and the IO proc takes no client data
                unsafe {
                    let description = &*Retained::as_ptr(&aggregate).cast();
                    if AudioHardwareCreateAggregateDevice(description, NonNull::from(&mut made.device)) != 0
                        || AudioDeviceCreateIOProcID(made.device, Some(io), std::ptr::null_mut(), NonNull::from(&mut made.proc_id)) != 0
                        || AudioDeviceStart(made.device, made.proc_id) != 0
                    {
                        return None;
                    }
                }
                Some(())
            })?;
            Some(made)
        }
    }

    impl Drop for Tap {
        fn drop(&mut self) {
            // SAFETY: only ids this struct made are passed, each once
            unsafe {
                if self.proc_id.is_some() {
                    AudioDeviceStop(self.device, self.proc_id);
                    AudioDeviceDestroyIOProcID(self.device, self.proc_id);
                }
                if self.device != 0 {
                    AudioHardwareDestroyAggregateDevice(self.device);
                }
                if let (true, Some((_, destroy))) = (self.tap != 0, api()) {
                    destroy(self.tap);
                }
            }
        }
    }

    /// The audio thread of the aggregate device: mixes to mono into the ring, nothing else.
    unsafe extern "C-unwind" fn io(
        _device: AudioObjectID,
        _now: NonNull<AudioTimeStamp>,
        input: NonNull<AudioBufferList>,
        _input_time: NonNull<AudioTimeStamp>,
        _output: NonNull<AudioBufferList>,
        _output_time: NonNull<AudioTimeStamp>,
        _client: *mut c_void,
    ) -> i32 {
        let list = input.as_ptr();
        // SAFETY: Core Audio passes `mNumberBuffers` buffers of f32 (the format was checked),
        // interleaved within each buffer
        unsafe {
            let first = std::ptr::addr_of!((*list).mBuffers).cast::<AudioBuffer>();
            let buffers = std::slice::from_raw_parts(first, (*list).mNumberBuffers as usize);
            let channels: usize = buffers.iter().map(|b| b.mNumberChannels as usize).sum();
            let frames = buffers
                .iter()
                .map(|b| if b.mData.is_null() { 0 } else { b.mDataByteSize as usize / 4 / (b.mNumberChannels as usize).max(1) })
                .min()
                .unwrap_or(0);
            let rate = APPLE.rate.load(Ordering::Relaxed);
            for frame in 0..frames {
                let mut sum = 0.0;
                for b in buffers {
                    let n = b.mNumberChannels as usize;
                    for c in 0..n {
                        sum += *b.mData.cast::<f32>().add(frame * n + c);
                    }
                }
                APPLE.push(sum / channels.max(1) as f32, rate);
            }
        }
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(hz: f32, amp: f32) -> [f32; FFT] {
        std::array::from_fn(|i| amp * (TAU * hz * i as f32 / 48_000.0).sin())
    }

    fn loudest(levels: &[u8; BANDS]) -> usize {
        (0..BANDS).max_by_key(|&i| levels[i]).unwrap()
    }

    #[test]
    fn one_kilohertz_lands_in_its_band_even_when_quiet() {
        // 40 * 400^(17/32) = 966 Hz to 40 * 400^(18/32) = 1164 Hz
        // 0.0001 is -80 dB, a low Music volume as the tap hears it
        for amp in [1.0, 0.005, 0.000_1] {
            let levels = Gain(GATE_DB).levels(band_db(&sine(1000.0, amp), 48_000));
            assert_eq!(loudest(&levels), 17, "amp {amp}");
            assert_eq!(levels[17], 255, "the gain fills the picture at amp {amp}");
            assert_eq!((levels[2], levels[30]), (0, 0));
        }
    }

    #[test]
    fn silence_and_faint_noise_give_zeros() {
        for amp in [0.0, 0.000_01] {
            assert_eq!(Gain(GATE_DB).levels(band_db(&sine(1000.0, amp), 48_000)), [0; BANDS]);
        }
    }

    #[test]
    fn ring_gives_the_newest_samples_in_order() {
        let ring = Ring::new();
        for i in 0..RING + 10 {
            ring.push(i as f32, 44_100);
        }
        let mut out = [0.0; FFT];
        assert_eq!(ring.latest(&mut out), (RING + 10, 44_100));
        assert_eq!((out[0], out[FFT - 1]), ((RING + 10 - FFT) as f32, (RING + 9) as f32));
    }

    #[test]
    fn one_worker_for_the_set_of_windows() {
        let mut s = Shared { windows: BTreeSet::new(), running: false, status: "live" };
        assert!(s.ask("main", true));
        assert_eq!(s.status, "idle");
        assert!(!s.ask("popout", true));
        assert!(!s.ask("main", false));
        assert_eq!(s.windows.iter().collect::<Vec<_>>(), ["popout"]);
    }

    #[test]
    fn status_says_why_the_picture_is_dark() {
        let (none, long) = (Duration::ZERO, NO_SOUND_AFTER);
        assert_eq!(status(true, false, true, 1.0, none), "unsupported");
        assert_eq!(status(false, false, true, 1.0, long), "live", "local files need no tap");
        assert_eq!(status(true, true, false, 1.0, long), "idle");
        assert_eq!(status(true, true, true, 1.0, none), "live");
        assert_eq!(status(true, true, true, 1.0, long), "no-sound");
        assert_eq!(status(true, true, true, 0.0, long), "live", "muted on purpose");
    }
}
