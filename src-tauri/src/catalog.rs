//! Public Apple Music charts and catalogue search, with no account and no key.
//!
//! Charts come from Apple's marketing RSS (`rss.marketingtools.apple.com`). Search and album
//! lookup use the iTunes Search API (`itunes.apple.com/search` and `/lookup`). Answers are mapped
//! to [`Item`] lists the Discover page can show. Chart lists are cached on disk for six hours;
//! searches stay in memory for ten minutes. Search traffic is capped at 15 requests a minute.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const UA: &str = "Plinth";
const TIMEOUT: Duration = Duration::from_secs(10);
const MAX_BODY: usize = 1_000_000;
const CHART_TTL: u64 = 6 * 60 * 60;
const SEARCH_TTL: Duration = Duration::from_secs(10 * 60);
const SEARCH_LIMIT: usize = 15;
const SEARCH_WINDOW: Duration = Duration::from_secs(60);
const COVER_PX: &str = "400x400bb";

/// One catalogue row: a song, album, artist or playlist.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Item {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub cover: Option<String>,
    pub released: Option<String>,
    pub secs: Option<f64>,
    pub explicit: bool,
    pub url: String,
}

#[derive(Serialize, Deserialize)]
struct ChartCache {
    saved: u64,
    items: Vec<Item>,
}

struct SearchHit {
    at: Instant,
    items: Vec<Item>,
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

fn http() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .timeout(TIMEOUT)
                .user_agent(UA)
                .build()
                .map_err(|e| format!("Could not start HTTP: {e}"))
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// Percent-encodes `s` for a URL query, leaving only unreserved characters as they are.
pub fn encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Two-letter storefront, lowercased. Anything else is refused.
pub fn country_code(raw: &str) -> Result<String, String> {
    let c = raw.trim().to_ascii_lowercase();
    if c.len() == 2 && c.bytes().all(|b| b.is_ascii_lowercase()) {
        Ok(c)
    } else {
        Err("Country must be two letters".into())
    }
}

fn chart_kind(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "albums" | "album" => Ok("albums"),
        "songs" | "song" => Ok("songs"),
        "playlists" | "playlist" => Ok("playlists"),
        _ => Err("Chart kind must be albums, songs or playlists".into()),
    }
}

fn album_id(raw: &str) -> Result<String, String> {
    let id = raw.trim();
    if !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()) {
        Ok(id.to_owned())
    } else {
        Err("Album id must be a number".into())
    }
}

/// Rewrites an Apple artwork URL to about 400 px, and drops anything that is not Apple's image host.
pub fn cover_url(raw: &str) -> Option<String> {
    let url = raw.trim();
    // is1-ssl to is5-ssl serve the same pictures
    let host = url.strip_prefix("https://")?.split('/').next()?;
    if !host.ends_with(".mzstatic.com") {
        return None;
    }
    let rewritten = url
        .replace("100x100bb", COVER_PX)
        .replace("60x60bb", COVER_PX)
        .replace("30x30bb", COVER_PX)
        .replace("100x100", "400x400");
    Some(rewritten)
}

fn date_only(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.len() >= 10 && s.as_bytes()[4] == b'-' && s.as_bytes()[7] == b'-' {
        Some(s[..10].to_owned())
    } else if s.is_empty() {
        None
    } else {
        Some(s.to_owned())
    }
}

fn is_explicit(flag: Option<&str>) -> bool {
    matches!(flag.map(|s| s.to_ascii_lowercase()).as_deref(), Some("explicit" | "explict"))
}

fn public_url(raw: &str) -> String {
    raw.trim().to_owned()
}

#[derive(Deserialize)]
struct RssFeed {
    feed: RssBody,
}

#[derive(Deserialize)]
struct RssBody {
    #[serde(default)]
    results: Vec<RssItem>,
}

#[derive(Deserialize)]
struct RssItem {
    id: Option<String>,
    name: Option<String>,
    #[serde(rename = "artistName")]
    artist_name: Option<String>,
    kind: Option<String>,
    #[serde(rename = "artworkUrl100")]
    artwork: Option<String>,
    url: Option<String>,
    #[serde(rename = "releaseDate")]
    release_date: Option<String>,
    #[serde(rename = "contentAdvisoryRating")]
    rating: Option<String>,
}

/// Parses a marketing RSS JSON feed into catalogue items.
pub fn parse_rss(json: &str) -> Result<Vec<Item>, String> {
    let feed: RssFeed = serde_json::from_str(json).map_err(|e| format!("Apple chart answer: {e}"))?;
    let mut out = Vec::new();
    for r in feed.feed.results {
        let id = r.id.unwrap_or_default();
        let title = r.name.unwrap_or_default();
        if id.is_empty() || title.is_empty() {
            continue;
        }
        let kind = match r.kind.as_deref() {
            Some("songs") => "song",
            Some("playlists") => "playlist",
            _ => "album",
        };
        out.push(Item {
            kind: kind.into(),
            id,
            title,
            artist: r.artist_name.unwrap_or_default(),
            album: String::new(),
            cover: r.artwork.as_deref().and_then(cover_url),
            released: r.release_date.as_deref().and_then(date_only),
            secs: None,
            explicit: is_explicit(r.rating.as_deref()),
            url: public_url(&r.url.unwrap_or_default()),
        });
    }
    Ok(out)
}

#[derive(Deserialize)]
struct ItunesAnswer {
    #[serde(default)]
    results: Vec<ItunesItem>,
}

#[derive(Deserialize)]
struct ItunesItem {
    #[serde(rename = "wrapperType")]
    wrapper: Option<String>,
    kind: Option<String>,
    #[serde(rename = "trackId")]
    track_id: Option<u64>,
    #[serde(rename = "collectionId")]
    collection_id: Option<u64>,
    #[serde(rename = "artistId")]
    artist_id: Option<u64>,
    #[serde(rename = "trackName")]
    track_name: Option<String>,
    #[serde(rename = "collectionName")]
    collection_name: Option<String>,
    #[serde(rename = "artistName")]
    artist_name: Option<String>,
    #[serde(rename = "artworkUrl100")]
    artwork: Option<String>,
    #[serde(rename = "trackViewUrl")]
    track_url: Option<String>,
    #[serde(rename = "collectionViewUrl")]
    collection_url: Option<String>,
    #[serde(rename = "artistLinkUrl")]
    artist_url: Option<String>,
    #[serde(rename = "releaseDate")]
    release_date: Option<String>,
    #[serde(rename = "trackTimeMillis")]
    millis: Option<u64>,
    #[serde(rename = "trackExplicitness")]
    track_explicit: Option<String>,
    #[serde(rename = "collectionExplicitness")]
    collection_explicit: Option<String>,
}

fn itunes_item(r: ItunesItem) -> Option<Item> {
    let wrapper = r.wrapper.as_deref().unwrap_or("");
    if wrapper == "artist" {
        let id = r.artist_id?.to_string();
        let title = r.artist_name.unwrap_or_default();
        if title.is_empty() {
            return None;
        }
        return Some(Item {
            kind: "artist".into(),
            id,
            title: title.clone(),
            artist: title,
            album: String::new(),
            cover: None,
            released: None,
            secs: None,
            explicit: false,
            url: public_url(&r.artist_url.unwrap_or_default()),
        });
    }
    if wrapper == "collection" || (r.kind.as_deref() == Some("album") && r.track_id.is_none()) {
        let id = r.collection_id?.to_string();
        let title = r.collection_name.unwrap_or_default();
        if title.is_empty() {
            return None;
        }
        return Some(Item {
            kind: "album".into(),
            id,
            title: title.clone(),
            artist: r.artist_name.unwrap_or_default(),
            album: title,
            cover: r.artwork.as_deref().and_then(cover_url),
            released: r.release_date.as_deref().and_then(date_only),
            secs: None,
            explicit: is_explicit(r.collection_explicit.as_deref()),
            url: public_url(&r.collection_url.unwrap_or_default()),
        });
    }
    if r.kind.as_deref() == Some("song") || wrapper == "track" {
        let id = r.track_id?.to_string();
        let title = r.track_name.unwrap_or_default();
        if title.is_empty() {
            return None;
        }
        return Some(Item {
            kind: "song".into(),
            id,
            title,
            artist: r.artist_name.unwrap_or_default(),
            album: r.collection_name.unwrap_or_default(),
            cover: r.artwork.as_deref().and_then(cover_url),
            released: r.release_date.as_deref().and_then(date_only),
            secs: r.millis.map(|m| m as f64 / 1000.0),
            explicit: is_explicit(r.track_explicit.as_deref()),
            url: public_url(&r.track_url.unwrap_or_default()),
        });
    }
    None
}

/// Parses an iTunes Search or Lookup JSON answer.
pub fn parse_itunes(json: &str) -> Result<Vec<Item>, String> {
    let answer: ItunesAnswer = serde_json::from_str(json).map_err(|e| format!("Apple search answer: {e}"))?;
    Ok(answer.results.into_iter().filter_map(itunes_item).collect())
}

async fn get_text(url: &str) -> Result<String, String> {
    let r = http()?.get(url).send().await.map_err(|e| format!("Could not reach Apple: {e}"))?;
    let status = r.status();
    if status.as_u16() == 429 || status.as_u16() == 403 {
        return Err(format!("Apple refused ({})", status.as_u16()));
    }
    if !status.is_success() {
        return Err(format!("Apple answered HTTP {}", status.as_u16()));
    }
    let bytes = r.bytes().await.map_err(|e| format!("Apple answer: {e}"))?;
    if bytes.len() > MAX_BODY {
        return Err("Apple answer was too large".into());
    }
    String::from_utf8(bytes.to_vec()).map_err(|_| "Apple answer was not text".into())
}

fn chart_file(base: &Path, country: &str, kind: &str) -> PathBuf {
    base.join("catalog").join(format!("charts-{country}-{kind}.json"))
}

fn read_chart_cache(base: &Path, country: &str, kind: &str) -> Option<Vec<Item>> {
    let cache: ChartCache = serde_json::from_slice(&std::fs::read(chart_file(base, country, kind)).ok()?).ok()?;
    if now().saturating_sub(cache.saved) < CHART_TTL {
        Some(cache.items)
    } else {
        None
    }
}

fn write_chart_cache(base: &Path, country: &str, kind: &str, items: &[Item]) {
    let file = chart_file(base, country, kind);
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let body = ChartCache { saved: now(), items: items.to_vec() };
    if let Ok(bytes) = serde_json::to_vec(&body) {
        let _ = std::fs::write(file, bytes);
    }
}

fn search_cache() -> &'static Mutex<HashMap<String, SearchHit>> {
    static CACHE: OnceLock<Mutex<HashMap<String, SearchHit>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn search_times() -> &'static Mutex<Vec<Instant>> {
    static TIMES: OnceLock<Mutex<Vec<Instant>>> = OnceLock::new();
    TIMES.get_or_init(|| Mutex::new(Vec::new()))
}

fn take_search_slot() -> Result<(), String> {
    let mut times = search_times().lock().map_err(|_| "Search lock failed".to_string())?;
    let now = Instant::now();
    times.retain(|t| now.duration_since(*t) < SEARCH_WINDOW);
    if times.len() >= SEARCH_LIMIT {
        return Err("Apple refused (429)".into());
    }
    times.push(now);
    Ok(())
}

fn cached_search(key: &str) -> Option<Vec<Item>> {
    let cache = search_cache().lock().ok()?;
    let hit = cache.get(key)?;
    if hit.at.elapsed() < SEARCH_TTL {
        Some(hit.items.clone())
    } else {
        None
    }
}

fn store_search(key: String, items: Vec<Item>) {
    if let Ok(mut cache) = search_cache().lock() {
        cache.retain(|_, hit| hit.at.elapsed() < SEARCH_TTL);
        cache.insert(key, SearchHit { at: Instant::now(), items });
    }
}

async fn fetch_search(country: &str, query: &str, entity: &str) -> Result<Vec<Item>, String> {
    take_search_slot()?;
    let url = format!(
        "https://itunes.apple.com/search?term={}&country={}&media=music&entity={}&limit=12",
        encode(query),
        encode(country),
        encode(entity)
    );
    parse_itunes(&get_text(&url).await?)
}

/// **Command.** Most-played albums, songs or playlists for a country.
#[tauri::command]
pub async fn catalog_charts(app: AppHandle, country: String, kind: String) -> Result<Vec<Item>, String> {
    let country = country_code(&country)?;
    let kind = chart_kind(&kind)?;
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    if let Some(items) = read_chart_cache(&base, &country, kind) {
        return Ok(items);
    }
    let url = format!("https://rss.marketingtools.apple.com/api/v2/{country}/music/most-played/25/{kind}.json");
    let items = parse_rss(&get_text(&url).await?)?;
    write_chart_cache(&base, &country, kind, &items);
    Ok(items)
}

/// **Command.** Catalogue search: songs, albums and artists.
#[tauri::command]
pub async fn catalog_search(country: String, query: String) -> Result<Vec<Item>, String> {
    let country = country_code(&country)?;
    let query = query.trim().to_owned();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    if query.len() > 200 {
        return Err("Search is too long".into());
    }
    let key = format!("{country}\0{}", query.to_lowercase());
    if let Some(items) = cached_search(&key) {
        return Ok(items);
    }
    let mut items = fetch_search(&country, &query, "song").await?;
    items.extend(fetch_search(&country, &query, "album").await?);
    items.extend(fetch_search(&country, &query, "musicArtist").await?);
    store_search(key, items.clone());
    Ok(items)
}

/// **Command.** Songs on one album, from iTunes Lookup.
#[tauri::command]
pub async fn catalog_album(id: String) -> Result<Vec<Item>, String> {
    let id = album_id(&id)?;
    let url = format!("https://itunes.apple.com/lookup?id={}&entity=song", encode(&id));
    parse_itunes(&get_text(&url).await?)
}

/// The search hits that are this artist by name.
fn named(hits: Vec<Item>, artist: &str) -> Vec<Item> {
    let want = crate::artist::normalise(artist);
    hits.into_iter().filter(|h| h.kind == "artist" && !want.is_empty() && crate::artist::normalise(&h.title) == want).collect()
}

fn holds(albums: &[Item], album: &str) -> bool {
    let want = crate::artist::normalise(album);
    albums.iter().any(|a| !want.is_empty() && crate::artist::normalise(&a.title) == want)
}

async fn artist_albums(country: &str, id: &str) -> Result<Vec<Item>, String> {
    take_search_slot()?;
    let url = format!(
        "https://itunes.apple.com/lookup?id={}&country={}&entity=album&limit=50",
        album_id(id)?,
        encode(country)
    );
    let mut items = parse_itunes(&get_text(&url).await?)?;
    items.retain(|i| i.kind == "album");
    Ok(items)
}

/// **Command.** An artist's albums in Apple's catalogue. When several artists have the name, the
/// one whose albums include `album` (an album the library has) is meant.
#[tauri::command]
pub async fn catalog_artist_albums(country: String, artist: String, album: String) -> Result<Vec<Item>, String> {
    let country = country_code(&country)?;
    let artist = artist.trim().to_owned();
    if artist.is_empty() {
        return Ok(Vec::new());
    }
    if artist.len() > 200 || album.len() > 300 {
        return Err("Search is too long".into());
    }
    let key = format!("artist\0{country}\0{}\0{}", artist.to_lowercase(), album.to_lowercase());
    if let Some(items) = cached_search(&key) {
        return Ok(items);
    }
    let found = named(fetch_search(&country, &artist, "musicArtist").await?, &artist);
    let mut items = Vec::new();
    // shortcut: only the first four with the name are looked into, to stay under Apple's request cap
    for candidate in found.iter().take(4) {
        let albums = artist_albums(&country, &candidate.id).await?;
        if found.len() == 1 || holds(&albums, &album) {
            items = albums;
            break;
        }
    }
    store_search(key, items.clone());
    Ok(items)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn country_is_two_letters() {
        assert_eq!(country_code("US").unwrap(), "us");
        assert_eq!(country_code(" gb ").unwrap(), "gb");
        assert!(country_code("usa").is_err());
        assert!(country_code("u").is_err());
        assert!(country_code("u1").is_err());
        assert!(country_code("").is_err());
    }

    #[test]
    fn artist_needs_the_exact_name_and_then_our_album() {
        let hit = |kind: &str, title: &str| Item {
            kind: kind.into(),
            id: "1".into(),
            title: title.into(),
            artist: title.into(),
            album: String::new(),
            cover: None,
            released: None,
            secs: None,
            explicit: false,
            url: String::new(),
        };
        let found = named(vec![hit("artist", "The North Hall"), hit("artist", "North Hall Band")], "north hall");
        assert_eq!(found.len(), 1);
        assert!(holds(&[hit("album", "Glass Field")], "glass  field"));
        assert!(!holds(&[hit("album", "Glass Field")], ""));
    }

    #[test]
    fn query_is_encoded() {
        assert_eq!(encode("Guns N' Roses & Co"), "Guns%20N%27%20Roses%20%26%20Co");
        assert_eq!(encode("a-b_c.d~e"), "a-b_c.d~e");
    }

    #[test]
    fn covers_ask_for_400_px_on_apple_host() {
        let url = cover_url("https://is1-ssl.mzstatic.com/image/thumb/x/100x100bb.jpg").unwrap();
        assert!(url.contains("400x400bb"));
        assert!(cover_url("https://evil.example/100x100bb.jpg").is_none());
        assert!(cover_url("http://is1-ssl.mzstatic.com/x/100x100bb.jpg").is_none());
    }

    #[test]
    fn rss_albums_songs_playlists_parse() {
        let albums = parse_rss(include_str!("catalog_fixtures/rss_albums.json")).unwrap();
        assert_eq!(albums.len(), 2);
        assert_eq!(albums[0].kind, "album");
        assert_eq!(albums[0].title, "Glass Field");
        assert_eq!(albums[0].artist, "North Hall");
        assert!(albums[0].explicit);
        assert!(albums[0].cover.as_ref().unwrap().contains("400x400"));
        assert_eq!(albums[0].url, "https://music.apple.com/us/album/glass-field/1001");
        assert!(!albums[1].explicit);

        let songs = parse_rss(include_str!("catalog_fixtures/rss_songs.json")).unwrap();
        assert_eq!(songs[0].kind, "song");
        assert_eq!(songs[0].id, "2001");
        assert!(songs[0].secs.is_none());

        let lists = parse_rss(include_str!("catalog_fixtures/rss_playlists.json")).unwrap();
        assert_eq!(lists[0].kind, "playlist");
        assert_eq!(lists[0].artist, "");
        assert!(lists[0].cover.as_ref().unwrap().contains("400x400"));
    }

    #[test]
    fn itunes_search_and_lookup_parse() {
        let hits = parse_itunes(include_str!("catalog_fixtures/search.json")).unwrap();
        assert_eq!(hits.len(), 3);
        assert_eq!(hits[0].kind, "song");
        assert_eq!(hits[0].album, "Glass Field");
        assert_eq!(hits[0].secs, Some(201.0));
        assert!(!hits[0].explicit);
        assert_eq!(hits[1].kind, "album");
        assert!(hits[1].explicit);
        assert_eq!(hits[2].kind, "artist");
        assert_eq!(hits[2].title, "North Hall");
        assert!(hits[2].cover.is_none());

        let album = parse_itunes(include_str!("catalog_fixtures/lookup_album.json")).unwrap();
        assert_eq!(album[0].kind, "album");
        assert_eq!(album[1].kind, "song");
        assert_eq!(album[1].released.as_deref(), Some("2026-10-17"));
    }

    #[test]
    fn chart_cache_expires_after_six_hours() {
        let dir = std::env::temp_dir().join("plinth_catalog_chart_test");
        let _ = std::fs::remove_dir_all(&dir);
        let items = parse_rss(include_str!("catalog_fixtures/rss_songs.json")).unwrap();
        write_chart_cache(&dir, "us", "songs", &items);
        assert_eq!(read_chart_cache(&dir, "us", "songs").unwrap(), items);
        let file = chart_file(&dir, "us", "songs");
        let mut cache: ChartCache = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        cache.saved = now().saturating_sub(CHART_TTL);
        std::fs::write(&file, serde_json::to_vec(&cache).unwrap()).unwrap();
        assert!(read_chart_cache(&dir, "us", "songs").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
