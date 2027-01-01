//! ListenBrainz submission client and durable offline queue.
//!
//! Sends `"playing_now"` when a track starts and `"single"` (or `"import"` for queued batches)
//! when Plinth counts a play. Off until the user connects a token in Settings.
//!
//! Privacy and safety:
//! - The user token lives only on disk in `<app data>/listenbrainz-token.json` (`0600` on Unix),
//!   written atomically through a temp file, and is never returned to the webview, logged, or
//!   included in error messages or URLs.
//! - Only title, artist, album, length (`duration_ms`) and play timestamp (`listened_at`) are
//!   stored in the queue or sent to ListenBrainz; file paths and Apple IDs are never sent.
//! - Error texts and logs never include tokens or track metadata.
//! - All network and queue I/O runs on its own background async task with timeouts and no locks
//!   shared with the audio thread.

use std::{
    fmt,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION, CONTENT_TYPE, RETRY_AFTER};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tokio::{
    sync::{mpsc, oneshot, Notify},
    time::Instant,
};

use crate::Track;

/// Production ListenBrainz API origin.
pub const BASE_URL: &str = "https://api.listenbrainz.org";

const UA: &str = concat!("Plinth/", env!("CARGO_PKG_VERSION"), " ( https://github.com/christufur/plinth-app )");
const MEDIA_PLAYER: &str = "Plinth";
const SUBMISSION_CLIENT: &str = "Plinth";
const CLIENT_VERSION: &str = env!("CARGO_PKG_VERSION");

const DEFAULT_TIMEOUT: Duration = Duration::from_secs(10);
/// ListenBrainz asks clients to stay at or below one request per second.
const DEFAULT_MIN_GAP: Duration = Duration::from_secs(1);
/// ListenBrainz `MAX_LISTENS_PER_REQUEST`.
const MAX_LISTENS_PER_REQUEST: usize = 1000;
/// ListenBrainz `MAX_LISTEN_PAYLOAD_SIZE` (10 MB).
const MAX_LISTEN_PAYLOAD_SIZE: usize = 10_240_000;
const MAX_VALIDATE_BYTES: usize = 64 * 1024;
const MAX_RATE_LIMIT_WAIT_SECS: f64 = 600.0;
const DEFAULT_RATE_LIMIT_WAIT: Duration = Duration::from_secs(5);

const TOKEN_FILE: &str = "listenbrainz-token.json";
const QUEUE_FILE: &str = "listenbrainz-queue.jsonl";

const MSG_EMPTY_TOKEN: &str = "Paste your user token from listenbrainz.org/settings.";
const MSG_BAD_TOKEN_CHARS: &str =
    "That token has unexpected characters. Copy your user token from listenbrainz.org/settings and try again.";
const MSG_INVALID_TOKEN: &str =
    "That token was not accepted. Copy your user token from listenbrainz.org/settings and try again.";
const MSG_OFFLINE: &str =
    "Online lookups are off. Turn on Online lookups above to connect to ListenBrainz.";
const MSG_RATE_LIMITED: &str = "ListenBrainz asked to slow down. Wait a moment and try again.";
const MSG_UNREACHABLE: &str =
    "Could not reach ListenBrainz. Check your internet connection and try again.";
const MSG_STORAGE_ERROR: &str = "Could not save your ListenBrainz connection on this device.";

/// Metadata for one listen. Never holds file paths, Apple IDs, or other identifiers.
#[derive(Clone, PartialEq, Eq)]
pub struct ListenMeta {
    pub artist_name: String,
    pub track_name: String,
    pub release_name: Option<String>,
    pub duration_ms: Option<u64>,
}

impl fmt::Debug for ListenMeta {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ListenMeta").finish_non_exhaustive()
    }
}

impl ListenMeta {
    /// Builds metadata from raw fields, returning `None` when title or artist is missing.
    pub fn from_fields(
        title: Option<&str>,
        artist: Option<&str>,
        album: Option<&str>,
        secs: Option<f64>,
    ) -> Option<Self> {
        let track_name = title.map(str::trim).filter(|s| !s.is_empty())?.to_owned();
        let artist_name = artist.map(str::trim).filter(|s| !s.is_empty())?.to_owned();
        let release_name = album.map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
        let duration_ms = secs
            .filter(|s| s.is_finite() && *s > 0.0)
            .map(|s| (s * 1000.0).round() as u64)
            .filter(|&ms| ms > 0);
        Some(Self {
            artist_name,
            track_name,
            release_name,
            duration_ms,
        })
    }

    /// Builds metadata from a [`Track`]. Uses track artist first so compilations keep the song's
    /// artist instead of "Various Artists", falling back to album artist only when absent.
    pub fn from_track(t: &Track) -> Option<Self> {
        let artist = t.artist.as_deref().or(t.album_artist.as_deref());
        Self::from_fields(Some(&t.title), artist, t.album.as_deref(), Some(t.secs))
    }
}

/// One counted play waiting to be sent, persisted as a line in `listenbrainz-queue.jsonl`.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct QueuedListen {
    pub listened_at: u64,
    pub artist_name: String,
    pub track_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
}

impl fmt::Debug for QueuedListen {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("QueuedListen")
            .field("listened_at", &self.listened_at)
            .finish_non_exhaustive()
    }
}

impl QueuedListen {
    pub fn new(at: u64, meta: ListenMeta) -> Self {
        Self {
            listened_at: at,
            artist_name: meta.artist_name,
            track_name: meta.track_name,
            release_name: meta.release_name,
            duration_ms: meta.duration_ms,
        }
    }
}

/// Connection state sent to the frontend. Never includes the token or any track names.
#[derive(Serialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub connected: bool,
    pub user_name: Option<String>,
    pub auth_failed: bool,
    pub queued: usize,
}

#[derive(Serialize, Deserialize, Clone)]
struct AuthFile {
    token: String,
    user_name: String,
    #[serde(default)]
    auth_failed: bool,
}

impl fmt::Debug for AuthFile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AuthFile")
            .field("token", &"[REDACTED]")
            .field("user_name", &self.user_name)
            .field("auth_failed", &self.auth_failed)
            .finish()
    }
}

#[derive(Serialize)]
struct AdditionalInfo {
    media_player: &'static str,
    media_player_version: &'static str,
    submission_client: &'static str,
    submission_client_version: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration_ms: Option<u64>,
}

#[derive(Serialize)]
struct TrackMetadata<'a> {
    artist_name: &'a str,
    track_name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    release_name: Option<&'a str>,
    additional_info: AdditionalInfo,
}

#[derive(Serialize)]
struct SubmitItem<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    listened_at: Option<u64>,
    track_metadata: TrackMetadata<'a>,
}

#[derive(Serialize)]
struct SubmitRequest<'a> {
    listen_type: &'static str,
    payload: Vec<SubmitItem<'a>>,
}

#[derive(Deserialize)]
struct ValidateResponse {
    #[serde(default)]
    valid: bool,
    #[serde(default)]
    user_name: Option<String>,
}

fn additional_info(duration_ms: Option<u64>) -> AdditionalInfo {
    AdditionalInfo {
        media_player: MEDIA_PLAYER,
        media_player_version: CLIENT_VERSION,
        submission_client: SUBMISSION_CLIENT,
        submission_client_version: CLIENT_VERSION,
        duration_ms,
    }
}

fn build_playing_now_json(meta: &ListenMeta) -> Result<Vec<u8>, String> {
    let req = SubmitRequest {
        listen_type: "playing_now",
        payload: vec![SubmitItem {
            listened_at: None,
            track_metadata: TrackMetadata {
                artist_name: &meta.artist_name,
                track_name: &meta.track_name,
                release_name: meta.release_name.as_deref(),
                additional_info: additional_info(meta.duration_ms),
            },
        }],
    };
    serde_json::to_vec(&req).map_err(|_| MSG_UNREACHABLE.to_owned())
}

fn build_listens_json(batch: &[QueuedListen]) -> Result<Vec<u8>, String> {
    let listen_type = if batch.len() == 1 { "single" } else { "import" };
    let payload = batch
        .iter()
        .map(|q| SubmitItem {
            listened_at: Some(q.listened_at),
            track_metadata: TrackMetadata {
                artist_name: &q.artist_name,
                track_name: &q.track_name,
                release_name: q.release_name.as_deref(),
                additional_info: additional_info(q.duration_ms),
            },
        })
        .collect();
    let req = SubmitRequest { listen_type, payload };
    serde_json::to_vec(&req).map_err(|_| MSG_UNREACHABLE.to_owned())
}

fn default_base_url() -> String {
    #[cfg(debug_assertions)]
    if let Ok(url) = std::env::var("PLINTH_LISTENBRAINZ_URL") {
        let trimmed = url.trim().trim_end_matches('/');
        if !trimmed.is_empty() {
            return trimmed.to_owned();
        }
    }
    BASE_URL.to_owned()
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn token_path(dir: &Path) -> PathBuf {
    dir.join(TOKEN_FILE)
}

fn queue_path(dir: &Path) -> PathBuf {
    dir.join(QUEUE_FILE)
}

fn write_file_atomic(path: &Path, bytes: &[u8], secret: bool) -> std::io::Result<()> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let tmp = path.with_extension(format!("{pid}.{n}.tmp"));

    let write_res = (|| -> std::io::Result<()> {
        #[cfg(unix)]
        if secret {
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            let mut f = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&tmp)?;
            f.write_all(bytes)?;
            f.sync_all()?;
            drop(f);
            std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
            return Ok(());
        }
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        Ok(())
    })();

    if let Err(e) = write_res {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }

    if let Err(e) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(())
}

fn read_auth(dir: &Path) -> Option<AuthFile> {
    let bytes = std::fs::read(token_path(dir)).ok()?;
    let auth: AuthFile = serde_json::from_slice(&bytes).ok()?;
    if auth.token.trim().is_empty() || auth.user_name.trim().is_empty() {
        return None;
    }
    Some(auth)
}

fn write_auth(dir: &Path, auth: &AuthFile) -> std::io::Result<()> {
    let bytes = serde_json::to_vec(auth).map_err(std::io::Error::other)?;
    write_file_atomic(&token_path(dir), &bytes, true)
}

fn remove_if_exists(path: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        res => res,
    }
}

fn read_queue(dir: &Path) -> Vec<QueuedListen> {
    let Ok(bytes) = std::fs::read(queue_path(dir)) else {
        return Vec::new();
    };
    bytes
        .split(|&b| b == b'\n')
        .filter(|line| !line.is_empty())
        .filter_map(|line| serde_json::from_slice(line).ok())
        .collect()
}

fn write_queue(dir: &Path, queue: &[QueuedListen]) -> std::io::Result<()> {
    let path = queue_path(dir);
    if queue.is_empty() {
        return remove_if_exists(&path);
    }
    let mut buf = Vec::with_capacity(queue.len() * 192);
    for item in queue {
        serde_json::to_writer(&mut buf, item).map_err(std::io::Error::other)?;
        buf.push(b'\n');
    }
    write_file_atomic(&path, &buf, false)
}

fn auth_header(token: &str) -> Result<HeaderValue, &'static str> {
    let val = format!("Token {token}");
    HeaderValue::from_str(&val).map_err(|_| MSG_BAD_TOKEN_CHARS)
}

fn parse_reset_wait(headers: &HeaderMap) -> Duration {
    // Prefer X-RateLimit-Reset-In because it does not depend on local clock accuracy.
    if let Some(secs) = headers
        .get("x-ratelimit-reset-in")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<f64>().ok())
        .filter(|s| s.is_finite() && *s >= 0.0)
    {
        return Duration::from_secs_f64(secs.clamp(0.0, MAX_RATE_LIMIT_WAIT_SECS));
    }
    if let Some(reset_at) = headers
        .get("x-ratelimit-reset")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
    {
        let diff = reset_at.saturating_sub(now_unix_secs()) as f64;
        return Duration::from_secs_f64(diff.clamp(0.0, MAX_RATE_LIMIT_WAIT_SECS));
    }
    if let Some(secs) = headers
        .get(RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<f64>().ok())
        .filter(|s| s.is_finite() && *s >= 0.0)
    {
        return Duration::from_secs_f64(secs.clamp(0.0, MAX_RATE_LIMIT_WAIT_SECS));
    }
    DEFAULT_RATE_LIMIT_WAIT
}

fn remaining_zero_wait(headers: &HeaderMap) -> Option<Duration> {
    let rem = headers
        .get("x-ratelimit-remaining")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok())?;
    (rem == 0).then(|| parse_reset_wait(headers))
}

async fn validate_token(
    client: &reqwest::Client,
    base_url: &str,
    token: &str,
) -> Result<String, String> {
    let header = auth_header(token).map_err(str::to_owned)?;
    let url = format!("{base_url}/1/validate-token");
    let mut resp = client
        .get(&url)
        .header(AUTHORIZATION, header)
        .send()
        .await
        .map_err(|_| MSG_UNREACHABLE.to_owned())?;

    match resp.status().as_u16() {
        200 => {
            if resp.content_length().is_some_and(|n| n > MAX_VALIDATE_BYTES as u64) {
                return Err(MSG_UNREACHABLE.to_owned());
            }
            let mut buf = Vec::new();
            while let Some(chunk) = resp.chunk().await.map_err(|_| MSG_UNREACHABLE.to_owned())? {
                if buf.len().saturating_add(chunk.len()) > MAX_VALIDATE_BYTES {
                    return Err(MSG_UNREACHABLE.to_owned());
                }
                buf.extend_from_slice(&chunk);
            }
            let parsed: ValidateResponse =
                serde_json::from_slice(&buf).map_err(|_| MSG_UNREACHABLE.to_owned())?;
            if parsed.valid {
                if let Some(name) = parsed
                    .user_name
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty())
                {
                    return Ok(name);
                }
            }
            Err(MSG_INVALID_TOKEN.to_owned())
        }
        400 | 401 => Err(MSG_INVALID_TOKEN.to_owned()),
        429 => Err(MSG_RATE_LIMITED.to_owned()),
        _ => Err(MSG_UNREACHABLE.to_owned()),
    }
}

enum SubmitOutcome {
    Accepted { rate_wait: Option<Duration> },
    BadRequest,
    Unauthorized,
    RateLimited(Duration),
    Transient,
    Cancelled,
}

async fn post_listens(
    client: &reqwest::Client,
    base_url: &str,
    token: &str,
    body: Vec<u8>,
    cancel: &Notify,
) -> SubmitOutcome {
    let Ok(header) = auth_header(token) else {
        return SubmitOutcome::Unauthorized;
    };
    let url = format!("{base_url}/1/submit-listens");
    let send = client
        .post(&url)
        .header(AUTHORIZATION, header)
        .header(CONTENT_TYPE, "application/json")
        .body(body)
        .send();

    let resp = tokio::select! {
        r = send => match r {
            Ok(resp) => resp,
            Err(_) => return SubmitOutcome::Transient,
        },
        _ = cancel.notified() => return SubmitOutcome::Cancelled,
    };

    match resp.status().as_u16() {
        200 => SubmitOutcome::Accepted {
            rate_wait: remaining_zero_wait(resp.headers()),
        },
        400 => SubmitOutcome::BadRequest,
        401 => SubmitOutcome::Unauthorized,
        429 => SubmitOutcome::RateLimited(parse_reset_wait(resp.headers())),
        _ => SubmitOutcome::Transient,
    }
}

enum WorkerCmd {
    SetOnline(bool),
    Status(oneshot::Sender<Status>),
    Connect {
        token: String,
        online: bool,
        reply: oneshot::Sender<Result<Status, String>>,
    },
    Disconnect(oneshot::Sender<Result<Status, String>>),
    PlayingNow(ListenMeta, u64),
    Enqueue(QueuedListen),
    #[cfg(test)]
    Sync(oneshot::Sender<()>),
}

struct Worker {
    dir: PathBuf,
    base_url: String,
    min_gap: Duration,
    client: reqwest::Client,
    cancel: Arc<Notify>,
    emit: Arc<dyn Fn(Status) + Send + Sync>,
    auth: Option<AuthFile>,
    queue: Vec<QueuedListen>,
    online: bool,
    rate_limit_until: Option<Instant>,
    last_request: Option<Instant>,
    newest_start: Arc<AtomicU64>,
}

impl Worker {
    fn status(&self) -> Status {
        Status {
            connected: self.auth.is_some(),
            user_name: self.auth.as_ref().map(|a| a.user_name.clone()),
            auth_failed: self.auth.as_ref().is_some_and(|a| a.auth_failed),
            queued: self.queue.len(),
        }
    }

    fn emit_status(&self) {
        (self.emit)(self.status());
    }

    fn can_send(&self) -> bool {
        self.online && self.auth.as_ref().is_some_and(|a| !a.auth_failed)
    }

    fn active_retry_deadline(&self) -> Option<Instant> {
        if !self.can_send() || self.queue.is_empty() {
            return None;
        }
        self.rate_limit_until
    }

    fn mark_auth_failed(&mut self) {
        if let Some(auth) = &mut self.auth {
            if !auth.auth_failed {
                auth.auth_failed = true;
                let _ = write_auth(&self.dir, auth);
                self.emit_status();
            }
        }
    }

    async fn wait_min_gap(&self) -> bool {
        if self.min_gap.is_zero() {
            return true;
        }
        let Some(last) = self.last_request else {
            return true;
        };
        let rem = self.min_gap.saturating_sub(last.elapsed());
        if rem.is_zero() {
            return true;
        }
        tokio::select! {
            _ = tokio::time::sleep(rem) => true,
            _ = self.cancel.notified() => false,
        }
    }

    async fn handle_cmd(&mut self, cmd: WorkerCmd) {
        match cmd {
            WorkerCmd::SetOnline(on) => {
                let was = self.online;
                self.online = on;
                if on && !was {
                    self.flush().await;
                }
            }
            WorkerCmd::Status(reply) => {
                let _ = reply.send(self.status());
            }
            WorkerCmd::Connect { token, online, reply } => {
                self.online = online;
                let res = self.connect(token).await;
                let ok = res.is_ok();
                let _ = reply.send(res);
                if ok {
                    self.flush().await;
                }
            }
            WorkerCmd::Disconnect(reply) => {
                self.auth = None;
                self.queue.clear();
                self.rate_limit_until = None;
                let r1 = remove_if_exists(&token_path(&self.dir));
                let r2 = remove_if_exists(&queue_path(&self.dir));
                let st = self.status();
                self.emit_status();
                let res = if r1.is_ok() && r2.is_ok() {
                    Ok(st)
                } else {
                    Err("Could not remove saved ListenBrainz data.".to_owned())
                };
                let _ = reply.send(res);
            }
            WorkerCmd::PlayingNow(meta, n) => {
                // after fast skips only the newest song counts; old ones would hold up counted plays
                if n == self.newest_start.load(Ordering::Relaxed) {
                    self.send_playing_now(meta).await;
                }
            }
            WorkerCmd::Enqueue(listen) => {
                if self.auth.is_none() {
                    return;
                }
                self.queue.push(listen);
                let _ = write_queue(&self.dir, &self.queue);
                self.emit_status();
                self.flush().await;
            }
            #[cfg(test)]
            WorkerCmd::Sync(reply) => {
                let _ = reply.send(());
            }
        }
    }

    async fn connect(&mut self, raw_token: String) -> Result<Status, String> {
        let token = raw_token.trim().to_owned();
        if token.is_empty() {
            return Err(MSG_EMPTY_TOKEN.to_owned());
        }
        if !self.online {
            return Err(MSG_OFFLINE.to_owned());
        }
        let user_name = validate_token(&self.client, &self.base_url, &token).await?;
        let auth = AuthFile {
            token,
            user_name,
            auth_failed: false,
        };
        write_auth(&self.dir, &auth).map_err(|_| MSG_STORAGE_ERROR.to_owned())?;
        self.auth = Some(auth);
        self.rate_limit_until = None;
        let st = self.status();
        self.emit_status();
        Ok(st)
    }

    async fn send_playing_now(&mut self, meta: ListenMeta) {
        if !self.can_send() {
            return;
        }
        if self.rate_limit_until.is_some_and(|d| Instant::now() < d) {
            return;
        }
        let Some(token) = self.auth.as_ref().map(|a| a.token.clone()) else {
            return;
        };
        let Ok(body) = build_playing_now_json(&meta) else {
            return;
        };
        if !self.wait_min_gap().await {
            return;
        }
        self.last_request = Some(Instant::now());
        match post_listens(&self.client, &self.base_url, &token, body, &self.cancel).await {
            SubmitOutcome::Accepted { rate_wait } => {
                if let Some(wait) = rate_wait {
                    self.rate_limit_until = Some(Instant::now() + wait);
                }
                if !self.queue.is_empty() {
                    self.flush().await;
                }
            }
            SubmitOutcome::Unauthorized => self.mark_auth_failed(),
            SubmitOutcome::RateLimited(wait) => {
                self.rate_limit_until = Some(Instant::now() + wait);
            }
            SubmitOutcome::BadRequest | SubmitOutcome::Transient | SubmitOutcome::Cancelled => {}
        }
    }

    async fn flush(&mut self) {
        let mut max_batch = MAX_LISTENS_PER_REQUEST;
        while self.can_send() && !self.queue.is_empty() {
            if self.rate_limit_until.is_some_and(|d| Instant::now() < d) {
                return;
            }
            self.rate_limit_until = None;

            let Some(token) = self.auth.as_ref().map(|a| a.token.clone()) else {
                return;
            };
            let (batch_len, body) = match self.prepare_batch(max_batch) {
                Some(pair) => pair,
                None => return,
            };
            if !self.wait_min_gap().await {
                return;
            }
            self.last_request = Some(Instant::now());
            match post_listens(&self.client, &self.base_url, &token, body, &self.cancel).await {
                SubmitOutcome::Accepted { rate_wait } => {
                    self.queue.drain(..batch_len);
                    let _ = write_queue(&self.dir, &self.queue);
                    self.emit_status();
                    max_batch = MAX_LISTENS_PER_REQUEST;
                    if let Some(wait) = rate_wait {
                        self.rate_limit_until = Some(Instant::now() + wait);
                    }
                }
                SubmitOutcome::BadRequest => {
                    if batch_len > 1 {
                        // Bisect the batch so one malformed entry cannot block good plays.
                        max_batch = (batch_len / 2).max(1);
                    } else {
                        self.queue.remove(0);
                        let _ = write_queue(&self.dir, &self.queue);
                        self.emit_status();
                        max_batch = MAX_LISTENS_PER_REQUEST;
                    }
                }
                SubmitOutcome::Unauthorized => {
                    self.mark_auth_failed();
                    return;
                }
                SubmitOutcome::RateLimited(wait) => {
                    self.rate_limit_until = Some(Instant::now() + wait);
                    return;
                }
                SubmitOutcome::Transient | SubmitOutcome::Cancelled => {
                    return;
                }
            }
        }
    }

    fn prepare_batch(&self, max_batch: usize) -> Option<(usize, Vec<u8>)> {
        let mut n = self.queue.len().min(max_batch).min(MAX_LISTENS_PER_REQUEST);
        while n > 0 {
            if let Ok(body) = build_listens_json(&self.queue[..n]) {
                if body.len() <= MAX_LISTEN_PAYLOAD_SIZE || n == 1 {
                    return Some((n, body));
                }
            }
            n /= 2;
        }
        None
    }
}

async fn run_worker(mut worker: Worker, mut rx: mpsc::UnboundedReceiver<WorkerCmd>) {
    worker.auth = read_auth(&worker.dir);
    worker.queue = read_queue(&worker.dir);
    worker.emit_status();

    loop {
        if let Some(deadline) = worker.active_retry_deadline() {
            tokio::select! {
                cmd = rx.recv() => {
                    let Some(cmd) = cmd else { break };
                    worker.handle_cmd(cmd).await;
                }
                _ = tokio::time::sleep_until(deadline) => {
                    worker.rate_limit_until = None;
                    worker.flush().await;
                }
            }
        } else {
            let Some(cmd) = rx.recv().await else { break };
            worker.handle_cmd(cmd).await;
        }
    }
}

/// Handle to the background ListenBrainz worker, stored as Tauri managed state.
#[derive(Clone)]
pub struct ListenBrainz {
    tx: mpsc::UnboundedSender<WorkerCmd>,
    cancel: Arc<Notify>,
    newest_start: Arc<AtomicU64>,
}

impl ListenBrainz {
    /// Starts the background worker for the Tauri app. Never touches the audio thread or blocks startup.
    pub fn spawn(app: AppHandle, dir: PathBuf) -> Self {
        let emit: Arc<dyn Fn(Status) + Send + Sync> = Arc::new(move |status| {
            let _ = app.emit("listenbrainz_status", status);
        });
        Self::spawn_with(dir, default_base_url(), DEFAULT_TIMEOUT, DEFAULT_MIN_GAP, emit)
    }

    fn spawn_with(
        dir: PathBuf,
        base_url: String,
        timeout: Duration,
        min_gap: Duration,
        emit: Arc<dyn Fn(Status) + Send + Sync>,
    ) -> Self {
        let (tx, rx) = mpsc::unbounded_channel();
        let cancel = Arc::new(Notify::new());
        let newest_start = Arc::new(AtomicU64::new(0));
        let client = reqwest::Client::builder()
            .timeout(timeout)
            .user_agent(UA)
            .build()
            .expect("HTTP client for ListenBrainz");
        let worker = Worker {
            dir,
            base_url: base_url.trim_end_matches('/').to_owned(),
            min_gap,
            client,
            cancel: Arc::clone(&cancel),
            emit,
            auth: None,
            queue: Vec::new(),
            online: false,
            rate_limit_until: None,
            last_request: None,
            newest_start: Arc::clone(&newest_start),
        };
        tauri::async_runtime::spawn(run_worker(worker, rx));
        Self { tx, cancel, newest_start }
    }

    pub fn set_online(&self, enabled: bool) {
        let _ = self.tx.send(WorkerCmd::SetOnline(enabled));
    }

    pub async fn status(&self) -> Status {
        let (reply, rx) = oneshot::channel();
        if self.tx.send(WorkerCmd::Status(reply)).is_err() {
            return Status::default();
        }
        rx.await.unwrap_or_default()
    }

    pub async fn connect(&self, token: String, online: bool) -> Result<Status, String> {
        let (reply, rx) = oneshot::channel();
        self.tx
            .send(WorkerCmd::Connect {
                token,
                online,
                reply,
            })
            .map_err(|_| MSG_UNREACHABLE.to_owned())?;
        rx.await.map_err(|_| MSG_UNREACHABLE.to_owned())?
    }

    pub async fn disconnect(&self) -> Result<Status, String> {
        self.cancel.notify_waiters();
        let (reply, rx) = oneshot::channel();
        self.tx
            .send(WorkerCmd::Disconnect(reply))
            .map_err(|_| MSG_STORAGE_ERROR.to_owned())?;
        rx.await.map_err(|_| MSG_STORAGE_ERROR.to_owned())?
    }

    /// Fire-and-forget `"playing_now"` notification. Returns immediately without waiting on I/O.
    pub fn playing_now(&self, meta: ListenMeta) {
        let n = self.newest_start.fetch_add(1, Ordering::Relaxed) + 1;
        let _ = self.tx.send(WorkerCmd::PlayingNow(meta, n));
    }

    /// Fire-and-forget counted play submission. Returns immediately without waiting on I/O.
    pub fn submit_play(&self, at: u64, meta: ListenMeta) {
        let _ = self.tx.send(WorkerCmd::Enqueue(QueuedListen::new(at, meta)));
    }

    #[cfg(test)]
    async fn sync(&self) {
        let (reply, rx) = oneshot::channel();
        if self.tx.send(WorkerCmd::Sync(reply)).is_ok() {
            let _ = rx.await;
        }
    }
}

/// **Command.** Current ListenBrainz connection state (never includes the token).
#[tauri::command]
pub async fn listenbrainz_status(lb: State<'_, ListenBrainz>) -> Result<Status, String> {
    Ok(lb.status().await)
}

/// **Command.** Validates a ListenBrainz user token, saves it on disk, and resumes queued plays.
#[tauri::command]
pub async fn listenbrainz_connect(
    token: String,
    online: bool,
    lb: State<'_, ListenBrainz>,
) -> Result<Status, String> {
    lb.connect(token, online).await
}

/// **Command.** Disconnects ListenBrainz, deleting the stored token and any waiting plays.
#[tauri::command]
pub async fn listenbrainz_disconnect(lb: State<'_, ListenBrainz>) -> Result<Status, String> {
    lb.disconnect().await
}

/// **Command.** Updates whether the app's Online lookups switch is on.
#[tauri::command]
pub fn listenbrainz_set_online(enabled: bool, lb: State<'_, ListenBrainz>) {
    lb.set_online(enabled);
}

/// **Command.** Sends a non-blocking `"playing_now"` update when a track starts.
#[tauri::command]
pub fn listenbrainz_playing_now(
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    secs: Option<f64>,
    lb: State<'_, ListenBrainz>,
) {
    if let Some(meta) = ListenMeta::from_fields(
        title.as_deref(),
        artist.as_deref(),
        album.as_deref(),
        secs,
    ) {
        lb.playing_now(meta);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        collections::VecDeque,
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
        sync::{
            atomic::{AtomicBool, Ordering as AtomicOrdering},
            Mutex,
        },
        thread,
    };

    #[derive(Clone, Debug)]
    struct RecordedReq {
        method: String,
        path: String,
        auth: Option<String>,
        body: String,
    }

    struct FakeResponse {
        status: u16,
        headers: Vec<(String, String)>,
        body: String,
        delay: Duration,
    }

    impl FakeResponse {
        fn json(status: u16, body: &str) -> Self {
            Self {
                status,
                headers: vec![("Content-Type".into(), "application/json".into())],
                body: body.into(),
                delay: Duration::ZERO,
            }
        }

        fn with_header(mut self, k: &str, v: &str) -> Self {
            self.headers.push((k.into(), v.into()));
            self
        }

        fn with_delay(mut self, delay: Duration) -> Self {
            self.delay = delay;
            self
        }
    }

    struct FakeServer {
        url: String,
        requests: Arc<Mutex<Vec<RecordedReq>>>,
        stop: Arc<AtomicBool>,
        addr: std::net::SocketAddr,
        handle: Option<thread::JoinHandle<()>>,
    }

    impl FakeServer {
        fn start<F>(handler: F) -> Self
        where
            F: Fn(&RecordedReq) -> FakeResponse + Send + Sync + 'static,
        {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let requests = Arc::new(Mutex::new(Vec::new()));
            let stop = Arc::new(AtomicBool::new(false));
            let reqs_bg = Arc::clone(&requests);
            let stop_bg = Arc::clone(&stop);
            let handler = Arc::new(handler);

            let handle = thread::spawn(move || {
                while !stop_bg.load(AtomicOrdering::Relaxed) {
                    let Ok((mut stream, _)) = listener.accept() else {
                        break;
                    };
                    if stop_bg.load(AtomicOrdering::Relaxed) {
                        break;
                    }
                    let reqs_conn = Arc::clone(&reqs_bg);
                    let handler_conn = Arc::clone(&handler);
                    thread::spawn(move || {
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                        let Ok(cloned) = stream.try_clone() else { return };
                        let mut reader = BufReader::new(cloned);
                        let mut first = String::new();
                        if reader.read_line(&mut first).unwrap_or(0) == 0 {
                            return;
                        }
                        let mut parts = first.split_whitespace();
                        let method = parts.next().unwrap_or("").to_owned();
                        let path = parts.next().unwrap_or("").to_owned();

                        let mut content_len = 0usize;
                        let mut auth = None;
                        loop {
                            let mut line = String::new();
                            if reader.read_line(&mut line).unwrap_or(0) == 0 {
                                break;
                            }
                            let trimmed = line.trim_end_matches(['\r', '\n']);
                            if trimmed.is_empty() {
                                break;
                            }
                            if let Some((k, v)) = trimmed.split_once(':') {
                                if k.eq_ignore_ascii_case("content-length") {
                                    content_len = v.trim().parse().unwrap_or(0);
                                } else if k.eq_ignore_ascii_case("authorization") {
                                    auth = Some(v.trim().to_owned());
                                }
                            }
                        }

                        let mut body_buf = vec![0u8; content_len];
                        if content_len > 0 {
                            let _ = reader.read_exact(&mut body_buf);
                        }
                        let body = String::from_utf8_lossy(&body_buf).into_owned();
                        let rec = RecordedReq {
                            method,
                            path,
                            auth,
                            body,
                        };
                        let resp = handler_conn(&rec);
                        reqs_conn.lock().unwrap().push(rec);

                        if !resp.delay.is_zero() {
                            thread::sleep(resp.delay);
                        }
                        let reason = match resp.status {
                            200 => "OK",
                            400 => "Bad Request",
                            401 => "Unauthorized",
                            429 => "Too Many Requests",
                            500 => "Internal Server Error",
                            _ => "Error",
                        };
                        let mut raw = format!(
                            "HTTP/1.1 {} {}\r\nContent-Length: {}\r\nConnection: close\r\n",
                            resp.status,
                            reason,
                            resp.body.len()
                        );
                        for (k, v) in resp.headers {
                            raw.push_str(&format!("{k}: {v}\r\n"));
                        }
                        raw.push_str("\r\n");
                        raw.push_str(&resp.body);
                        let _ = stream.write_all(raw.as_bytes());
                        let _ = stream.flush();
                    });
                }
            });

            Self {
                url: format!("http://{}", addr),
                requests,
                stop,
                addr,
                handle: Some(handle),
            }
        }

        fn taken(&self) -> Vec<RecordedReq> {
            self.requests.lock().unwrap().clone()
        }
    }

    impl Drop for FakeServer {
        fn drop(&mut self) {
            self.stop.store(true, AtomicOrdering::Relaxed);
            let _ = std::net::TcpStream::connect(self.addr);
            if let Some(h) = self.handle.take() {
                let _ = h.join();
            }
        }
    }

    fn temp_dir(name: &str) -> PathBuf {
        static N: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "plinth_lb_{}_{}_{}",
            name,
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn noop_emit() -> Arc<dyn Fn(Status) + Send + Sync> {
        Arc::new(|_| {})
    }

    fn sample_meta(title: &str, artist: &str) -> ListenMeta {
        ListenMeta::from_fields(Some(title), Some(artist), Some("Test Album"), Some(215.4)).unwrap()
    }

    #[test]
    fn request_bodies_have_expected_schema_and_no_path_or_id() {
        let local_track = Track {
            path: "/Users/secret/Music/01 - Song.flac".into(),
            title: "Midnight Signal".into(),
            artist: Some("Boreal Drift".into()),
            album_artist: Some("Various Artists".into()),
            album: Some("Northern Atlas".into()),
            track_no: Some(1),
            disc: Some(1),
            year: Some(2025),
            isrc: Some("USRC17607839".into()),
            genre: Some("Ambient".into()),
            secs: 215.4,
            added: 1_700_000_000,
            extra: false,
        };
        let meta = ListenMeta::from_track(&local_track).unwrap();
        assert_eq!(meta.artist_name, "Boreal Drift");

        let single_raw = String::from_utf8(
            build_listens_json(&[QueuedListen::new(1_735_718_400, meta.clone())]).unwrap(),
        )
        .unwrap();
        let single: serde_json::Value = serde_json::from_str(&single_raw).unwrap();
        assert_eq!(single["listen_type"], "single");
        assert_eq!(single["payload"].as_array().unwrap().len(), 1);
        assert_eq!(single["payload"][0]["listened_at"], 1_735_718_400);
        let tm = &single["payload"][0]["track_metadata"];
        assert_eq!(tm["artist_name"], "Boreal Drift");
        assert_eq!(tm["track_name"], "Midnight Signal");
        assert_eq!(tm["release_name"], "Northern Atlas");
        assert_eq!(tm["additional_info"]["media_player"], "Plinth");
        assert_eq!(tm["additional_info"]["media_player_version"], CLIENT_VERSION);
        assert_eq!(tm["additional_info"]["submission_client"], "Plinth");
        assert_eq!(tm["additional_info"]["submission_client_version"], CLIENT_VERSION);
        assert_eq!(tm["additional_info"]["duration_ms"], 215_400);
        // Must never contain path, apple id, or ISRC.
        assert!(!single_raw.contains("/Users/secret"));
        assert!(!single_raw.contains("USRC17607839"));
        assert!(!single_raw.contains("path"));

        // Apple Music track: no apple:<id> anywhere in payload.
        let apple_track = Track {
            path: "apple:0123456789ABCDEF".into(),
            title: "Harbor Glass".into(),
            artist: Some("Klara Lindqvist".into()),
            album_artist: None,
            album: None,
            track_no: None,
            disc: None,
            year: None,
            isrc: None,
            genre: None,
            secs: 180.0,
            added: 0,
            extra: true,
        };
        let apple_meta = ListenMeta::from_track(&apple_track).unwrap();
        let pn_raw = String::from_utf8(build_playing_now_json(&apple_meta).unwrap()).unwrap();
        let pn: serde_json::Value = serde_json::from_str(&pn_raw).unwrap();
        assert_eq!(pn["listen_type"], "playing_now");
        assert!(pn["payload"][0].get("listened_at").is_none());
        assert!(pn["payload"][0]["track_metadata"].get("release_name").is_none());
        assert_eq!(pn["payload"][0]["track_metadata"]["additional_info"]["duration_ms"], 180_000);
        assert!(!pn_raw.contains("apple:"));
        assert!(!pn_raw.contains("0123456789ABCDEF"));

        // Missing title or artist is skipped.
        assert!(ListenMeta::from_fields(Some(""), Some("Artist"), None, Some(120.0)).is_none());
        assert!(ListenMeta::from_fields(Some("Title"), None, None, Some(120.0)).is_none());
        assert!(ListenMeta::from_fields(Some("Title"), Some("   "), None, Some(120.0)).is_none());
    }

    #[test]
    fn token_saved_with_0600_and_never_leaked_in_errors_or_status() {
        let dir = temp_dir("perms");
        let secret_token = "test-secret-token-value-999";
        let server = FakeServer::start(|req| {
            if req.path == "/1/validate-token" {
                if req.auth.as_deref() == Some("Token test-secret-token-value-999") {
                    FakeResponse::json(200, r#"{"valid":true,"user_name":"alice"}"#)
                } else {
                    FakeResponse::json(200, r#"{"valid":false}"#)
                }
            } else {
                FakeResponse::json(200, r#"{"status":"ok"}"#)
            }
        });

        tauri::async_runtime::block_on(async {
            let lb = ListenBrainz::spawn_with(
                dir.clone(),
                server.url.clone(),
                Duration::from_secs(2),
                Duration::ZERO,
                noop_emit(),
            );
            // Offline connect must refuse without contacting the server.
            let off_err = lb.connect(secret_token.into(), false).await.unwrap_err();
            assert!(!off_err.contains(secret_token));
            assert!(server.taken().is_empty());

            // Wrong token error must not contain the token itself.
            let bad = lb.connect("wrong-secret-xyz".into(), true).await.unwrap_err();
            assert!(!bad.contains("wrong-secret-xyz"));
            assert!(!token_path(&dir).exists());

            // Valid token saves file with 0600 on Unix.
            let st = lb.connect(secret_token.into(), true).await.unwrap();
            assert_eq!(st.connected, true);
            assert_eq!(st.user_name.as_deref(), Some("alice"));
            assert_eq!(st.auth_failed, false);
            let status_json = serde_json::to_string(&st).unwrap();
            assert!(!status_json.contains(secret_token));

            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = std::fs::metadata(token_path(&dir))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777;
                assert_eq!(mode, 0o600);
            }

            // Disconnect deletes token and queue.
            let st = lb.disconnect().await.unwrap();
            assert!(!st.connected);
            assert!(!token_path(&dir).exists());
            assert!(!queue_path(&dir).exists());
        });

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn nothing_sent_when_off_or_online_switch_off_and_queued_plays_flush_across_restart() {
        let dir = temp_dir("restart");
        let server = FakeServer::start(|req| match req.path.as_str() {
            "/1/validate-token" => FakeResponse::json(200, r#"{"valid":true,"user_name":"bob"}"#),
            "/1/submit-listens" => FakeResponse::json(200, r#"{"status":"ok"}"#),
            _ => FakeResponse::json(404, "{}"),
        });

        tauri::async_runtime::block_on(async {
            // 1. Disconnected (off by default): nothing sent and nothing queued.
            let lb = ListenBrainz::spawn_with(
                dir.clone(),
                server.url.clone(),
                Duration::from_secs(2),
                Duration::ZERO,
                noop_emit(),
            );
            lb.set_online(true);
            lb.playing_now(sample_meta("Song 0", "Artist"));
            lb.submit_play(1_700_000_000, sample_meta("Song 0", "Artist"));
            lb.sync().await;
            assert!(server.taken().is_empty());
            assert!(!queue_path(&dir).exists());

            // 2. Connect, then turn online switch OFF: playing_now is dropped, plays wait on disk.
            lb.connect("tok-1".into(), true).await.unwrap();
            lb.set_online(false);
            lb.playing_now(sample_meta("Never Queued", "Artist"));
            lb.submit_play(1_700_000_100, sample_meta("First", "Artist"));
            lb.submit_play(1_700_000_200, sample_meta("Second", "Artist"));
            lb.sync().await;

            // Only the validate-token request happened; no submit-listens while online is off.
            assert_eq!(server.taken().len(), 1);
            assert_eq!(server.taken()[0].method, "GET");
            assert_eq!(server.taken()[0].path, "/1/validate-token");
            let on_disk = read_queue(&dir);
            assert_eq!(on_disk.len(), 2);
            assert_eq!(on_disk[0].track_name, "First");
            assert_eq!(on_disk[1].track_name, "Second");
            drop(lb);

            // 3. Simulated app restart: new worker loads token + queue and flushes as "import" oldest first.
            let lb2 = ListenBrainz::spawn_with(
                dir.clone(),
                server.url.clone(),
                Duration::from_secs(2),
                Duration::ZERO,
                noop_emit(),
            );
            // Still offline until frontend sends online=true -> nothing sent yet.
            lb2.sync().await;
            assert_eq!(server.taken().len(), 1);

            lb2.set_online(true);
            lb2.sync().await;
            let reqs = server.taken();
            assert_eq!(reqs.len(), 2);
            assert_eq!(reqs[1].method, "POST");
            assert_eq!(reqs[1].path, "/1/submit-listens");
            let body: serde_json::Value = serde_json::from_str(&reqs[1].body).unwrap();
            assert_eq!(body["listen_type"], "import");
            assert_eq!(body["payload"].as_array().unwrap().len(), 2);
            assert_eq!(body["payload"][0]["listened_at"], 1_700_000_100);
            assert_eq!(body["payload"][0]["track_metadata"]["track_name"], "First");
            assert_eq!(body["payload"][1]["listened_at"], 1_700_000_200);
            assert_eq!(body["payload"][1]["track_metadata"]["track_name"], "Second");

            // Queue file is gone after 200 OK; a second online toggle must NOT double-send.
            assert!(!queue_path(&dir).exists());
            lb2.set_online(false);
            lb2.set_online(true);
            lb2.sync().await;
            assert_eq!(server.taken().len(), 2);
        });

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn bad_play_400_does_not_block_other_queued_plays() {
        let dir = temp_dir("http400");
        let accepted = Arc::new(Mutex::new(Vec::<String>::new()));
        let accepted_bg = Arc::clone(&accepted);
        let server = FakeServer::start(move |req| {
            if req.path == "/1/validate-token" {
                return FakeResponse::json(200, r#"{"valid":true,"user_name":"carol"}"#);
            }
            let v: serde_json::Value = serde_json::from_str(&req.body).unwrap();
            let items = v["payload"].as_array().unwrap();
            if items
                .iter()
                .any(|it| it["track_metadata"]["track_name"] == "Bad Track")
            {
                return FakeResponse::json(400, r#"{"code":400,"error":"invalid"}"#);
            }
            for it in items {
                accepted_bg
                    .lock()
                    .unwrap()
                    .push(it["track_metadata"]["track_name"].as_str().unwrap().to_owned());
            }
            FakeResponse::json(200, r#"{"status":"ok"}"#)
        });

        tauri::async_runtime::block_on(async {
            let lb = ListenBrainz::spawn_with(
                dir.clone(),
                server.url.clone(),
                Duration::from_secs(2),
                Duration::ZERO,
                noop_emit(),
            );
            lb.connect("tok-400".into(), true).await.unwrap();
            lb.set_online(false);
            lb.submit_play(1_700_001_000, sample_meta("Good 1", "Artist"));
            lb.submit_play(1_700_001_100, sample_meta("Bad Track", "Artist"));
            lb.submit_play(1_700_001_200, sample_meta("Good 2", "Artist"));
            lb.sync().await;

            lb.set_online(true);
            lb.sync().await;

            assert_eq!(*accepted.lock().unwrap(), vec!["Good 1", "Good 2"]);
            assert!(read_queue(&dir).is_empty());
        });

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn http_401_stops_sending_keeps_plays_and_marks_auth_failed() {
        let dir = temp_dir("http401");
        let allow_tok2 = Arc::new(AtomicBool::new(false));
        let allow_bg = Arc::clone(&allow_tok2);
        let server = FakeServer::start(move |req| {
            if req.path == "/1/validate-token" {
                return FakeResponse::json(200, r#"{"valid":true,"user_name":"dave"}"#);
            }
            if req.auth.as_deref() == Some("Token tok-new") && allow_bg.load(AtomicOrdering::Relaxed)
            {
                return FakeResponse::json(200, r#"{"status":"ok"}"#);
            }
            FakeResponse::json(401, r#"{"code":401,"error":"unauthorized"}"#)
        });

        tauri::async_runtime::block_on(async {
            let lb = ListenBrainz::spawn_with(
                dir.clone(),
                server.url.clone(),
                Duration::from_secs(2),
                Duration::ZERO,
                noop_emit(),
            );
            lb.connect("tok-old".into(), true).await.unwrap();
            lb.submit_play(1_700_002_000, sample_meta("Kept 1", "Artist"));
            lb.sync().await;

            let st = lb.status().await;
            assert!(st.connected);
            assert!(st.auth_failed);
            assert_eq!(st.queued, 1);

            // Further plays wait on disk without making network requests.
            let count_after_401 = server.taken().len();
            lb.playing_now(sample_meta("Ignored Now", "Artist"));
            lb.submit_play(1_700_002_100, sample_meta("Kept 2", "Artist"));
            lb.sync().await;
            assert_eq!(server.taken().len(), count_after_401);
            assert_eq!(read_queue(&dir).len(), 2);

            // Reconnecting with a working token flushes the kept plays.
            allow_tok2.store(true, AtomicOrdering::Relaxed);
            let st2 = lb.connect("tok-new".into(), true).await.unwrap();
            assert!(!st2.auth_failed);
            lb.sync().await;
            assert!(read_queue(&dir).is_empty());
            assert_eq!(lb.status().await.queued, 0);
        });

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn http_429_respects_reset_header_and_retries_after_window() {
        let dir = temp_dir("http429");
        let responses = Arc::new(Mutex::new(VecDeque::from([
            FakeResponse::json(429, r#"{"code":429}"#).with_header("X-RateLimit-Reset-In", "0.25"),
            FakeResponse::json(200, r#"{"status":"ok"}"#),
        ])));
        let resp_bg = Arc::clone(&responses);
        let submit_times = Arc::new(Mutex::new(Vec::<std::time::Instant>::new()));
        let times_bg = Arc::clone(&submit_times);

        let server = FakeServer::start(move |req| {
            if req.path == "/1/validate-token" {
                return FakeResponse::json(200, r#"{"valid":true,"user_name":"eve"}"#);
            }
            times_bg.lock().unwrap().push(std::time::Instant::now());
            resp_bg
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(|| FakeResponse::json(200, r#"{"status":"ok"}"#))
        });

        tauri::async_runtime::block_on(async {
            let lb = ListenBrainz::spawn_with(
                dir.clone(),
                server.url.clone(),
                Duration::from_secs(2),
                Duration::ZERO,
                noop_emit(),
            );
            lb.connect("tok-429".into(), true).await.unwrap();
            lb.submit_play(1_700_003_000, sample_meta("Rate Limited", "Artist"));
            lb.sync().await;
            // Still queued right after 429.
            assert_eq!(lb.status().await.queued, 1);

            // Wait past the 250 ms reset window for automatic retry.
            tokio::time::sleep(Duration::from_millis(450)).await;
            lb.sync().await;
            assert_eq!(lb.status().await.queued, 0);
            assert!(read_queue(&dir).is_empty());

            let times = submit_times.lock().unwrap();
            assert_eq!(times.len(), 2);
            assert!(times[1].duration_since(times[0]) >= Duration::from_millis(200));
        });

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn timeout_keeps_play_queued_and_does_not_block_caller() {
        let dir = temp_dir("timeout");
        let slow_first = Arc::new(AtomicBool::new(true));
        let slow_bg = Arc::clone(&slow_first);
        let server = FakeServer::start(move |req| {
            if req.path == "/1/validate-token" {
                return FakeResponse::json(200, r#"{"valid":true,"user_name":"frank"}"#);
            }
            if slow_bg.swap(false, AtomicOrdering::Relaxed) {
                FakeResponse::json(200, r#"{"status":"ok"}"#).with_delay(Duration::from_millis(500))
            } else {
                FakeResponse::json(200, r#"{"status":"ok"}"#)
            }
        });

        tauri::async_runtime::block_on(async {
            let lb = ListenBrainz::spawn_with(
                dir.clone(),
                server.url.clone(),
                Duration::from_millis(120),
                Duration::ZERO,
                noop_emit(),
            );
            lb.connect("tok-to".into(), true).await.unwrap();

            // Calling submit_play and playing_now must return immediately even when the server hangs.
            let t0 = std::time::Instant::now();
            lb.submit_play(1_700_004_000, sample_meta("Slow Song", "Artist"));
            lb.playing_now(sample_meta("Next Song", "Artist"));
            assert!(t0.elapsed() < Duration::from_millis(20));

            lb.sync().await;
            // First submit timed out, then playing_now succeeded and flushed the queued play!
            assert_eq!(lb.status().await.queued, 0);
            assert!(read_queue(&dir).is_empty());
        });

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn fast_skips_send_only_the_newest_song() {
        let dir = temp_dir("skips");
        let server = FakeServer::start(|req| {
            if req.path == "/1/validate-token" {
                return FakeResponse::json(200, r#"{"valid":true,"user_name":"gina"}"#);
            }
            FakeResponse::json(200, r#"{"status":"ok"}"#).with_delay(Duration::from_millis(100))
        });

        tauri::async_runtime::block_on(async {
            let lb = ListenBrainz::spawn_with(
                dir.clone(),
                server.url.clone(),
                Duration::from_secs(5),
                Duration::ZERO,
                noop_emit(),
            );
            lb.connect("tok-skip".into(), true).await.unwrap();
            for i in 0..20 {
                lb.playing_now(sample_meta(&format!("Skip {i}"), "Artist"));
            }
            lb.sync().await;
        });

        let sent: Vec<_> = server.taken().into_iter().filter(|r| r.path == "/1/submit-listens").collect();
        // the first may already be on its way when the next song starts
        assert!(sent.len() <= 2, "{} messages", sent.len());
        assert!(sent.last().unwrap().body.contains("Skip 19"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
