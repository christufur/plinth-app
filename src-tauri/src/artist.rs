//! Artist photos from MusicBrainz, Wikidata and Wikimedia Commons, all without keys.
//!
//! A release search by artist and album names the right artist among those who share a name; the
//! artist's Wikidata link gives a Commons file (property P18), and only a picture under a licence
//! that allows reuse is kept. The cache is `artists/<key>.*` under the app data folder:
//!
//! - `.img` and `.json`: the fetched picture and its credit.
//! - `.miss`: the unix time a look-up found nothing, trusted for [`MISS_TTL`]; an empty search is
//!   trusted only for [`EMPTY_SEARCH_TTL`].
//! - `.own`: the owner's own picture, which wins over the look-up.
//! - `.off`: the owner removed the picture; no more look-ups.

use std::{
    path::{Path, PathBuf},
    sync::OnceLock,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::{catalog::encode, online};

/// The same as online.rs sends.
const UA: &str = concat!("Plinth/", env!("CARGO_PKG_VERSION"), " ( https://github.com/christufur/plinth-app )");
const TIMEOUT: Duration = Duration::from_secs(10);
const MISS_TTL: u64 = 7 * 24 * 60 * 60;
const EMPTY_SEARCH_TTL: u64 = 24 * 60 * 60;
const MAX_JSON: usize = 1_000_000;
const MAX_PICTURE: usize = 4 * 1024 * 1024;
const MAX_OWN: u64 = 20 * 1024 * 1024;
const PICTURE_HOST: &str = "upload.wikimedia.org";

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Credit {
    pub author: String,
    pub license: String,
    pub license_url: String,
    pub page: String,
}

#[derive(Serialize, Debug)]
pub struct Photo {
    url: String,
    /// `None` for the owner's own picture.
    credit: Option<Credit>,
}

/// A name as compared between services: lowercase letters and digits, `&` read as "and", without a
/// leading "the".
// shortcut: accents are not folded, so "é" and "e" differ and that artist gets no photo
pub(crate) fn normalise(name: &str) -> String {
    let lower = name.trim().to_lowercase().replace('&', " and ");
    let lower = lower.strip_prefix("the ").unwrap_or(&lower);
    lower.chars().filter(|c| c.is_alphanumeric()).collect()
}

/// The MusicBrainz artist ID behind a credit named `artist` in a release search answer.
fn artist_id(answer: &Value, artist: &str) -> Option<String> {
    let want = normalise(artist);
    if want.is_empty() {
        return None;
    }
    answer["releases"].as_array()?.iter().flat_map(|r| r["artist-credit"].as_array().into_iter().flatten()).find_map(|c| {
        let same = [&c["name"], &c["artist"]["name"]].iter().any(|n| n.as_str().is_some_and(|n| normalise(n) == want));
        let id = c["artist"]["id"].as_str()?;
        (same && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')).then(|| id.to_owned())
    })
}

/// The Wikidata item ID among an artist's URL relations.
fn wikidata_id(answer: &Value) -> Option<String> {
    answer["relations"].as_array()?.iter().filter(|r| r["type"] == "wikidata").find_map(|r| {
        let id = r["url"]["resource"].as_str()?.rsplit('/').next()?;
        let number = id.strip_prefix('Q')?;
        (!number.is_empty() && number.bytes().all(|b| b.is_ascii_digit())).then(|| id.to_owned())
    })
}

/// Whether a Commons licence name allows reuse: CC0, public domain, CC BY or CC BY-SA.
fn reusable(license: &str) -> bool {
    let l = license.trim().to_ascii_lowercase().replace('-', " ");
    if l.split_whitespace().any(|w| w == "nc" || w == "nd") {
        return false;
    }
    l.starts_with("cc0") || l.starts_with("public domain") || l == "pd" || l == "cc by" || l.starts_with("cc by ")
}

/// Commons writes authors and licences as HTML: tags off, the common entities read, spaces joined.
fn strip_html(raw: &str) -> String {
    let mut out = String::new();
    let mut tag = false;
    for c in raw.chars() {
        match c {
            '<' => tag = true,
            '>' if tag => {
                tag = false;
                out.push(' ');
            }
            c if !tag => out.push(c),
            _ => {}
        }
    }
    let out = out.replace("&nbsp;", " ").replace("&quot;", "\"").replace("&#39;", "'").replace("&#039;", "'");
    let out = out.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&");
    out.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(200).collect()
}

/// Only `https://upload.wikimedia.org/…` is downloaded.
fn picture_url(raw: &str) -> Option<reqwest::Url> {
    let url = reqwest::Url::parse(raw).ok()?;
    (url.scheme() == "https" && url.host_str() == Some(PICTURE_HOST) && url.port().is_none()).then_some(url)
}

/// The type of a JPEG, PNG or WebP picture, by its first bytes.
fn picture_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else {
        None
    }
}

/// The picture URL and credit in a Commons `imageinfo` answer, if its licence allows reuse.
fn commons_picture(answer: &Value) -> Option<(String, Credit)> {
    let info = &answer["query"]["pages"][0]["imageinfo"][0];
    let meta = |k: &str| strip_html(info["extmetadata"][k]["value"].as_str().unwrap_or(""));
    let license = meta("LicenseShortName");
    if !reusable(&license) {
        return None;
    }
    let author = Some(meta("Artist")).filter(|a| !a.is_empty()).unwrap_or_else(|| "Unknown author".into());
    let https = |u: String| if u.starts_with("https://") || u.starts_with("http://") { u } else { String::new() };
    let credit = Credit {
        author,
        license,
        license_url: https(meta("LicenseUrl")),
        page: https(info["descriptionurl"].as_str().unwrap_or("").to_owned()),
    };
    Some((info["thumburl"].as_str()?.to_owned(), credit))
}

fn client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .timeout(TIMEOUT)
                .user_agent(UA)
                // a redirect could leave the checked host
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|e| format!("Could not start HTTP: {e}"))
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// What a status means: `Ok(true)` an answer, `Ok(false)` nothing there (a miss), `Err` try again later.
fn answered(status: u16) -> Result<bool, String> {
    match status {
        200..=299 => Ok(true),
        404 | 410 => Ok(false),
        _ => Err(format!("HTTP {status}")),
    }
}

/// The body, or `None` for "nothing there" and for a body over `max`.
async fn get(url: reqwest::Url, max: usize) -> Result<Option<Vec<u8>>, String> {
    let mut r = client()?.get(url).send().await.map_err(|e| e.to_string())?;
    if !answered(r.status().as_u16())? {
        return Ok(None);
    }
    if r.content_length().is_some_and(|n| n > max as u64) {
        return Ok(None);
    }
    let mut body = Vec::new();
    while let Some(chunk) = r.chunk().await.map_err(|e| e.to_string())? {
        if body.len() + chunk.len() > max {
            return Ok(None);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(Some(body))
}

async fn json(url: &str) -> Result<Option<Value>, String> {
    let url = reqwest::Url::parse(url).map_err(|e| e.to_string())?;
    let Some(body) = get(url, MAX_JSON).await? else {
        return Ok(None);
    };
    parse(&body).map(Some)
}

/// An answer that reports an error is not an answer: these services can send one with status 200.
fn parse(body: &[u8]) -> Result<Value, String> {
    let v: Value = serde_json::from_slice(body).map_err(|e| e.to_string())?;
    match v.get("error") {
        Some(e) => Err(e.to_string()),
        None => Ok(v),
    }
}

enum Found {
    Picture(Vec<u8>, Credit),
    /// The search named no such artist. An overloaded search can answer like this too.
    NoArtist,
    /// The artist is known and has no picture we may use.
    NoPicture,
}

/// The time to write into `.miss`: an empty search is dated back, so that it ends sooner.
fn miss_stamp(now: u64, empty_search: bool) -> u64 {
    if empty_search {
        now.saturating_sub(MISS_TTL - EMPTY_SEARCH_TTL)
    } else {
        now
    }
}

/// A MusicBrainz request in its rate-limit slot. Its search sheds load with a 503 that asks for one
/// second, so the slot's own wait is enough before another try.
async fn musicbrainz(url: &str) -> Result<Option<Value>, String> {
    let mut tries = 3;
    loop {
        online::slot().await;
        tries -= 1;
        match json(url).await {
            Err(e) if tries > 0 && e == "HTTP 503" => {}
            answer => return answer,
        }
    }
}

/// `Err` is a failed request, never a miss.
async fn look_up(artist: &str, album: &str) -> Result<Found, String> {
    let lucene = |s: &str| s.replace('\\', "\\\\").replace('"', "\\\"");
    // the same query form as online.rs
    let query = format!("release:\"{}\" AND artist:\"{}\"", lucene(album), lucene(artist));
    let url = format!("https://musicbrainz.org/ws/2/release/?query={}&fmt=json&limit=5", encode(&query));
    let Some(id) = musicbrainz(&url).await?.and_then(|v| artist_id(&v, artist)) else {
        return Ok(Found::NoArtist);
    };
    let url = format!("https://musicbrainz.org/ws/2/artist/{id}?inc=url-rels&fmt=json");
    let Some(item) = musicbrainz(&url).await?.and_then(|v| wikidata_id(&v)) else {
        return Ok(Found::NoPicture);
    };
    let url = format!("https://www.wikidata.org/w/api.php?action=wbgetclaims&entity={item}&property=P18&format=json");
    let file = json(&url).await?.and_then(|v| v["claims"]["P18"][0]["mainsnak"]["datavalue"]["value"].as_str().map(str::to_owned));
    let Some(file) = file else {
        return Ok(Found::NoPicture);
    };
    let url = format!(
        "https://commons.wikimedia.org/w/api.php?action=query&titles={}&prop=imageinfo&iiprop=url%7Cextmetadata&iiurlwidth=1000&format=json&formatversion=2",
        encode(&format!("File:{file}"))
    );
    let Some((picture, credit)) = json(&url).await?.and_then(|v| commons_picture(&v)) else {
        return Ok(Found::NoPicture);
    };
    let Some(picture) = picture_url(&picture) else {
        return Ok(Found::NoPicture);
    };
    let bytes = get(picture, MAX_PICTURE).await?;
    Ok(match bytes.filter(|b| picture_mime(b).is_some()) {
        Some(b) => Found::Picture(b, credit),
        None => Found::NoPicture,
    })
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// The cache file of `artist` with extension `ext`, named by an FNV-1a hash of the name.
fn file(base: &Path, artist: &str, ext: &str) -> PathBuf {
    let hash = artist.trim().to_lowercase().bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| {
        (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
    });
    base.join("artists").join(format!("{hash:016x}.{ext}"))
}

fn photo(bytes: &[u8], credit: Option<Credit>) -> Option<Photo> {
    let mime = picture_mime(bytes)?;
    Some(Photo { url: format!("data:{mime};base64,{}", STANDARD.encode(bytes)), credit })
}

/// What the cache says: `Some` is the answer, `None` means a look-up is due.
fn cached(base: &Path, artist: &str) -> Option<Option<Photo>> {
    if let Ok(bytes) = std::fs::read(file(base, artist, "own")) {
        return Some(photo(&bytes, None));
    }
    if file(base, artist, "off").exists() {
        return Some(None);
    }
    let credit = std::fs::read(file(base, artist, "json")).ok().and_then(|b| serde_json::from_slice(&b).ok());
    if let (Some(credit), Ok(bytes)) = (credit, std::fs::read(file(base, artist, "img"))) {
        return Some(photo(&bytes, Some(credit)));
    }
    let missed = std::fs::read_to_string(file(base, artist, "miss")).ok().and_then(|s| s.trim().parse::<u64>().ok());
    missed.is_some_and(|since| now().saturating_sub(since) < MISS_TTL).then_some(None)
}

fn write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, bytes).map_err(|e| format!("Could not save the picture: {e}"))
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

/// **Command.** The artist's picture: the owner's, the cached one, or a fresh look-up when `online`.
/// `album` tells artists with one name apart; without it there is no look-up.
#[tauri::command]
pub async fn artist_photo(app: AppHandle, name: String, album: String, online: bool) -> Result<Option<Photo>, String> {
    let base = data_dir(&app)?;
    if let Some(answer) = cached(&base, &name) {
        return Ok(answer);
    }
    let (artist, album) = (name.trim(), album.trim());
    if !online || artist.is_empty() || album.is_empty() {
        return Ok(None);
    }
    let found = look_up(artist, album).await?;
    // the owner may have changed this artist while the look-up ran
    if let Some(answer) = cached(&base, &name) {
        return Ok(answer);
    }
    let (bytes, credit) = match found {
        Found::Picture(bytes, credit) => (bytes, credit),
        miss => {
            let stamp = miss_stamp(now(), matches!(miss, Found::NoArtist));
            let _ = write(&file(&base, &name, "miss"), stamp.to_string().as_bytes());
            return Ok(None);
        }
    };
    // still shown this time if it cannot be cached
    let _ = write(&file(&base, &name, "img"), &bytes);
    let _ = write(&file(&base, &name, "json"), &serde_json::to_vec(&credit).map_err(|e| e.to_string())?);
    Ok(photo(&bytes, Some(credit)))
}

/// **Command.** Copies the owner's picture for an artist.
#[tauri::command]
pub async fn set_artist_photo(app: AppHandle, name: String, path: String) -> Result<Option<Photo>, String> {
    let base = data_dir(&app)?;
    use_own(&base, &name, Path::new(&path))
}

fn use_own(base: &Path, name: &str, from: &Path) -> Result<Option<Photo>, String> {
    let meta = std::fs::metadata(from).map_err(|e| format!("Could not read the picture: {e}"))?;
    if !meta.is_file() || meta.len() > MAX_OWN {
        return Err("Choose a picture smaller than 20 MB.".into());
    }
    let bytes = std::fs::read(from).map_err(|e| format!("Could not read the picture: {e}"))?;
    if picture_mime(&bytes).is_none() {
        return Err("Choose a JPEG, PNG or WebP picture.".into());
    }
    write(&file(base, name, "own"), &bytes)?;
    let _ = std::fs::remove_file(file(base, name, "off"));
    Ok(photo(&bytes, None))
}

/// **Command.** Removes the artist's picture and stops looking for one.
#[tauri::command]
pub async fn remove_artist_photo(app: AppHandle, name: String) -> Result<(), String> {
    remove(&data_dir(&app)?, &name)
}

fn remove(base: &Path, name: &str) -> Result<(), String> {
    write(&file(base, name, "off"), b"")?;
    for ext in ["own", "img", "json", "miss"] {
        let _ = std::fs::remove_file(file(base, name, ext));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn names_match_after_normalising() {
        assert_eq!(normalise("The North  Hall"), normalise("north hall"));
        assert_eq!(normalise("A & B"), normalise("a and b"));
        assert_ne!(normalise("North Hall"), normalise("North Halls"));
        let answer = json!({"releases": [
            {"artist-credit": [{"name": "Other", "artist": {"id": "aa-1", "name": "Other"}}]},
            {"artist-credit": [{"name": "North Hall", "artist": {"id": "bb-2", "name": "North Hall (band)"}}]},
        ]});
        assert_eq!(artist_id(&answer, "north hall").as_deref(), Some("bb-2"));
        assert_eq!(artist_id(&answer, "South Hall"), None);
        assert_eq!(artist_id(&answer, "!!!"), None);
    }

    #[test]
    fn wikidata_link_is_a_q_number() {
        let rels = |u: &str| json!({"relations": [{"type": "wikidata", "url": {"resource": u}}]});
        assert_eq!(wikidata_id(&rels("https://www.wikidata.org/wiki/Q42")).as_deref(), Some("Q42"));
        assert_eq!(wikidata_id(&rels("https://www.wikidata.org/wiki/Q4&x=1")), None);
    }

    #[test]
    fn only_reusable_licences_pass() {
        for ok in ["CC0", "Public domain", "CC BY 4.0", "CC BY-SA 3.0 de", "cc-by-sa-2.0"] {
            assert!(reusable(ok), "{ok}");
        }
        for no in ["CC BY-NC 2.0", "CC BY-ND 4.0", "CC BY-NC-SA 3.0", "GFDL", "Fair use", ""] {
            assert!(!reusable(no), "{no}");
        }
    }

    #[test]
    fn commons_answer_gives_picture_and_plain_credit() {
        let answer = |license: &str| json!({"query": {"pages": [{"imageinfo": [{
            "thumburl": "https://upload.wikimedia.org/a.jpg",
            "descriptionurl": "https://commons.wikimedia.org/wiki/File:A.jpg",
            "extmetadata": {
                "Artist": {"value": "<a href=\"//x\">Jo&amp;Co</a>\n <span>studio</span>"},
                "LicenseShortName": {"value": license},
                "LicenseUrl": {"value": "javascript:alert(1)"},
            }}]}]}});
        let (url, credit) = commons_picture(&answer("CC BY 2.0")).unwrap();
        assert_eq!(url, "https://upload.wikimedia.org/a.jpg");
        assert_eq!(credit.author, "Jo&Co studio");
        assert_eq!(credit.license_url, "");
        assert_eq!(commons_picture(&answer("CC BY-NC 2.0")), None);
        assert_eq!(strip_html("a <b>b</b>&nbsp;c"), "a b c");
    }

    #[test]
    fn only_the_picture_host_over_https() {
        assert!(picture_url("https://upload.wikimedia.org/x.jpg").is_some());
        for bad in [
            "http://upload.wikimedia.org/x.jpg",
            "https://upload.wikimedia.org.evil.example/x.jpg",
            "https://evil.example/upload.wikimedia.org",
            "https://upload.wikimedia.org@evil.example/x.jpg",
            "https://upload.wikimedia.org:8443/x.jpg",
        ] {
            assert!(picture_url(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn a_missing_answer_is_a_miss_and_a_busy_server_is_not() {
        assert_eq!(answered(200), Ok(true));
        assert_eq!(answered(404), Ok(false));
        assert!(answered(503).is_err());
        assert!(answered(429).is_err());
    }

    #[test]
    fn an_empty_search_ends_after_a_day_and_an_error_answer_is_no_miss() {
        let now = 10 * MISS_TTL;
        assert_eq!(now - miss_stamp(now, false), 0);
        assert_eq!(MISS_TTL - (now - miss_stamp(now, true)), EMPTY_SEARCH_TTL);
        assert!(parse(br#"{"error": "busy"}"#).is_err());
        assert!(parse(br#"{"releases": []}"#).is_ok());
    }

    #[test]
    fn own_picture_wins_and_remove_stops_the_look_up() {
        let dir = std::env::temp_dir().join("plinth_artist_test");
        let _ = std::fs::remove_dir_all(&dir);
        assert!(cached(&dir, "A").is_none(), "a look-up is due");
        write(&file(&dir, "A", "miss"), now().to_string().as_bytes()).unwrap();
        assert!(matches!(cached(&dir, "a "), Some(None)));
        write(&file(&dir, "A", "miss"), (now() - MISS_TTL).to_string().as_bytes()).unwrap();
        assert!(cached(&dir, "A").is_none(), "an old miss is asked again");

        let picture = dir.join("mine.png");
        std::fs::write(&picture, b"\x89PNG\r\n\x1a\n").unwrap();
        use_own(&dir, "A", &picture).unwrap();
        assert!(cached(&dir, "A").unwrap().unwrap().url.starts_with("data:image/png;base64,"));
        remove(&dir, "A").unwrap();
        assert!(matches!(cached(&dir, "A"), Some(None)));
        std::fs::write(&picture, b"not a picture").unwrap();
        assert!(use_own(&dir, "A", &picture).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
