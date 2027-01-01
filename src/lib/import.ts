// Pure playlist import and library matching: no runes, no Tauri, so `bun test` can run it
import type { Track } from "./library.svelte";

export type ImportedTrack = {
  title: string;
  artists: string[];
  album: string | null;
  secs: number | null;
  isrc: string | null;
  location: string | null;
  uri: string | null;
};

export type ImportedPlaylist = {
  name: string;
  liked: boolean;
  tracks: ImportedTrack[];
  // web streams an M3U named, which are not songs and were left out
  streams?: number;
};

export type MatchResult = {
  wanted: ImportedTrack;
  path: string | null;
  near?: string;
};

// --- Text decoding ---

function isZip(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08)
  );
}

function isBinaryPlist(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 6 &&
    bytes[0] === 0x62 &&
    bytes[1] === 0x70 &&
    bytes[2] === 0x6c &&
    bytes[3] === 0x69 &&
    bytes[4] === 0x73 &&
    bytes[5] === 0x74
  );
}

function decodeText(bytes: Uint8Array): string {
  if (bytes.length === 0) {
    throw new Error("This file is empty. Export a playlist from Apple Music or Spotify and try again.");
  }
  if (isZip(bytes)) {
    throw new Error(
      "This is a zip file. Unzip it first, then choose the playlist files inside (such as Playlist1.json, YourLibrary.json, or the .csv files).",
    );
  }
  if (isBinaryPlist(bytes)) {
    throw new Error(
      "This is a binary Apple plist file. In Apple Music, use File > Library > Export Library or Export Playlist as XML.",
    );
  }

  let text: string;
  // BOM takes priority over heuristics
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = new TextDecoder("utf-16le").decode(bytes.subarray(2));
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    text = new TextDecoder("utf-16be").decode(bytes.subarray(2));
  } else if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    text = decodeUtf8OrWin1252(bytes.subarray(3));
  } else {
    // No BOM: UTF-16 without a BOM puts 0x00 in most odd (LE) or even (BE) byte slots for ASCII headers
    const sample = Math.min(bytes.length, 2048);
    let evenZero = 0;
    let oddZero = 0;
    for (let i = 0; i < sample; i++) {
      if (bytes[i] === 0) {
        if ((i & 1) === 0) evenZero++;
        else oddZero++;
      }
    }
    const half = sample >> 1;
    if (half >= 4 && oddZero > half * 0.3 && evenZero < half * 0.1) {
      text = new TextDecoder("utf-16le").decode(bytes);
    } else if (half >= 4 && evenZero > half * 0.3 && oddZero < half * 0.1) {
      text = new TextDecoder("utf-16be").decode(bytes);
    } else {
      text = decodeUtf8OrWin1252(bytes);
    }
  }

  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text;
}

function decodeUtf8OrWin1252(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

// --- Small helpers ---

function firstNonSpace(s: string): number {
  let i = 0;
  while (i < s.length) {
    const c = s.charCodeAt(i);
    if (c !== 32 && c !== 9 && c !== 10 && c !== 13) return i;
    i++;
  }
  return s.length;
}

function fileStem(name: string, underscoresToSpaces = false): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const cleaned = (underscoresToSpaces ? stem.replace(/_/g, " ") : stem).trim();
  return cleaned || "Imported Playlist";
}

function cleanText(v: unknown, dropJsNull = false): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!t) return null;
  if (dropJsNull && (t === "undefined" || t === "null")) return null;
  return t;
}

function parseMs(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.trim()) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n / 1000);
}

function parseSecs(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? Math.round(v) : null;
  if (typeof v !== "string") return null;
  const t = v.trim().replace(/s$/i, "");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function cleanIsrc(v: unknown): string | null {
  const t = cleanText(v, true);
  if (!t) return null;
  const norm = t.replace(/[-\s]+/g, "").toUpperCase();
  return norm || null;
}

// Exportify (watsonbox) joins artists with ", " and escapes commas inside names as "\,"
function splitEscapedComma(s: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && i + 1 < s.length && s[i + 1] === ",") {
      cur += ",";
      i++;
    } else if (ch === ",") {
      const part = cur.trim();
      if (part) out.push(part);
      cur = "";
    } else {
      cur += ch;
    }
  }
  const last = cur.trim();
  if (last) out.push(last);
  return out;
}

function splitDelimited(s: string, sep: string): string[] {
  return s
    .split(sep)
    .map((p) => p.trim())
    .filter(Boolean);
}

function titleFromLocation(loc: string): string {
  let s = loc.trim();
  if (/^file:\/\//i.test(s)) {
    try {
      s = decodeURIComponent(s);
    } catch {
      // keep raw path when percent-encoding is broken
    }
  }
  const base = s.split(/[\\/]/).pop() ?? s;
  const dot = base.lastIndexOf(".");
  return (dot > 0 ? base.slice(0, dot) : base).trim();
}

// --- XML entity decoding ---

function unescapeXml(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/g, (m, dec, hex, named) => {
    if (dec) {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    if (hex) {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    if (named === "amp") return "&";
    if (named === "lt") return "<";
    if (named === "gt") return ">";
    if (named === "quot") return '"';
    if (named === "apos") return "'";
    return m;
  });
}

// --- Apple Music XML plist reader ---

// Linear indexOf scanner: reuses cursor fields and skips unused keys without allocating per-tag objects
// so a 50 MB Library.xml parses in a fraction of a second
function parseApplePlist(xml: string): ImportedPlaylist[] {
  const len = xml.length;
  let pos = 0;

  // 0 = EOF, 1 = open <name>, 2 = close </name>, 3 = self <name/>
  let tagKind = 0;
  let nameStart = 0;
  let nameEnd = 0;

  const malformed = () => new Error("This Apple Music XML file is incomplete or malformed.");

  function tagIs(expected: string): boolean {
    const n = expected.length;
    if (nameEnd - nameStart !== n) return false;
    for (let i = 0; i < n; i++) {
      if (xml.charCodeAt(nameStart + i) !== expected.charCodeAt(i)) return false;
    }
    return true;
  }

  function nextTag(): number {
    while (pos < len) {
      const lt = xml.indexOf("<", pos);
      if (lt === -1) {
        pos = len;
        tagKind = 0;
        return 0;
      }
      const next = xml.charCodeAt(lt + 1);
      // comment <!-- ... -->
      if (next === 33 && xml.startsWith("<!--", lt)) {
        const close = xml.indexOf("-->", lt + 4);
        if (close === -1) throw malformed();
        pos = close + 3;
        continue;
      }
      // declaration <!DOCTYPE ...> or processing instruction <?xml ...?>
      if (next === 33 || next === 63) {
        const gt = xml.indexOf(">", lt + 2);
        if (gt === -1) throw malformed();
        pos = gt + 1;
        continue;
      }
      const gt = xml.indexOf(">", lt + 1);
      if (gt === -1) throw malformed();
      pos = gt + 1;

      if (next === 47) {
        let endName = lt + 2;
        while (endName < gt && xml.charCodeAt(endName) > 32) endName++;
        tagKind = 2;
        nameStart = lt + 2;
        nameEnd = endName;
        return 2;
      }
      const self = xml.charCodeAt(gt - 1) === 47;
      let endName = lt + 1;
      const limit = self ? gt - 1 : gt;
      while (endName < limit && xml.charCodeAt(endName) > 32) endName++;
      tagKind = self ? 3 : 1;
      nameStart = lt + 1;
      nameEnd = endName;
      return tagKind;
    }
    tagKind = 0;
    return 0;
  }

  // Read text up to the immediate closing tag and verify its name matches
  function readLeafText(expectedCloseStart: number, expectedCloseEnd: number): string {
    const start = pos;
    const lt = xml.indexOf("<", start);
    if (lt === -1 || xml.charCodeAt(lt + 1) !== 47) throw malformed();
    const gt = xml.indexOf(">", lt + 2);
    if (gt === -1) throw malformed();
    const expectedLen = expectedCloseEnd - expectedCloseStart;
    if (gt - (lt + 2) !== expectedLen) throw malformed();
    for (let i = 0; i < expectedLen; i++) {
      if (xml.charCodeAt(lt + 2 + i) !== xml.charCodeAt(expectedCloseStart + i)) throw malformed();
    }
    pos = gt + 1;
    return xml.slice(start, lt);
  }

  function skipValue(): void {
    const kind = nextTag();
    if (kind === 0 || kind === 2) throw malformed();
    if (kind === 3) return;
    if (tagIs("dict") || tagIs("array")) {
      let depth = 1;
      while (depth > 0) {
        const k = nextTag();
        if (k === 0) throw malformed();
        if (k === 1) depth++;
        else if (k === 2) depth--;
      }
      return;
    }
    // Leaf tags (<string>, <integer>, <date>, <data>, <real>) contain no child elements
    const lt = xml.indexOf("<", pos);
    if (lt === -1 || xml.charCodeAt(lt + 1) !== 47) throw malformed();
    const gt = xml.indexOf(">", lt + 2);
    if (gt === -1) throw malformed();
    pos = gt + 1;
  }

  function readStringValue(): string {
    const kind = nextTag();
    if (kind === 0 || kind === 2) throw malformed();
    if (kind === 3) return "";
    return unescapeXml(readLeafText(nameStart, nameEnd));
  }

  function readIntValue(): number | null {
    const kind = nextTag();
    if (kind === 0 || kind === 2) throw malformed();
    if (kind === 3) return null;
    const raw = readLeafText(nameStart, nameEnd).trim();
    const n = Number.parseInt(raw, 10);
    return Number.isFinite(n) ? n : null;
  }

  function readBoolValue(): boolean {
    const kind = nextTag();
    if (kind === 0 || kind === 2) throw malformed();
    const isTrue = tagIs("true");
    if (kind === 3) return isTrue;
    readLeafText(nameStart, nameEnd);
    return isTrue;
  }

  type PlistTrackEntry = { track: ImportedTrack; loved: boolean };
  type RawPlaylist = { name: string; trackIds: string[] };

  const tracksById = new Map<string, PlistTrackEntry>();
  const rawPlaylists: RawPlaylist[] = [];

  function parseTrackDict(outerKey: string): void {
    const open = nextTag();
    if ((open !== 1 && open !== 3) || !tagIs("dict")) throw malformed();
    if (open === 3) return;

    let id = outerKey;
    let title = "";
    let artist: string | null = null;
    let albumArtist: string | null = null;
    let album: string | null = null;
    let secs: number | null = null;
    let location: string | null = null;
    let persistentId: string | null = null;
    let loved = false;

    while (true) {
      const k = nextTag();
      if (k === 0) throw malformed();
      if (k === 2) {
        if (!tagIs("dict")) throw malformed();
        break;
      }
      if (k !== 1 || !tagIs("key")) throw malformed();
      const key = readLeafText(nameStart, nameEnd);
      switch (key) {
        case "Track ID": {
          const n = readIntValue();
          if (n !== null) id = String(n);
          break;
        }
        case "Name":
          title = readStringValue().trim();
          break;
        case "Artist":
          artist = readStringValue().trim() || null;
          break;
        case "Album Artist":
          albumArtist = readStringValue().trim() || null;
          break;
        case "Album":
          album = readStringValue().trim() || null;
          break;
        case "Total Time": {
          const ms = readIntValue();
          secs = ms !== null && ms > 0 ? Math.round(ms / 1000) : null;
          break;
        }
        case "Location":
          location = readStringValue().trim() || null;
          break;
        case "Persistent ID":
          persistentId = readStringValue().trim() || null;
          break;
        case "Loved":
        case "Favorited":
          if (readBoolValue()) loved = true;
          break;
        default:
          skipValue();
          break;
      }
    }

    const who = artist ?? albumArtist;
    tracksById.set(id, {
      loved,
      track: {
        title: title || (location ? titleFromLocation(location) : ""),
        artists: who ? [who] : [],
        album,
        secs,
        isrc: null,
        location,
        uri: persistentId ? `apple:${persistentId}` : null,
      },
    });
  }

  function parseTracksDict(): void {
    const open = nextTag();
    if ((open !== 1 && open !== 3) || !tagIs("dict")) throw malformed();
    if (open === 3) return;
    while (true) {
      const k = nextTag();
      if (k === 0) throw malformed();
      if (k === 2) {
        if (!tagIs("dict")) throw malformed();
        break;
      }
      if (k !== 1 || !tagIs("key")) throw malformed();
      const trackKey = readLeafText(nameStart, nameEnd);
      parseTrackDict(trackKey);
    }
  }

  function parsePlaylistItems(): string[] {
    const open = nextTag();
    if ((open !== 1 && open !== 3) || !tagIs("array")) throw malformed();
    if (open === 3) return [];
    const ids: string[] = [];
    while (true) {
      const k = nextTag();
      if (k === 0) throw malformed();
      if (k === 2) {
        if (!tagIs("array")) throw malformed();
        break;
      }
      if (!tagIs("dict")) throw malformed();
      if (k === 3) continue;
      while (true) {
        const inner = nextTag();
        if (inner === 0) throw malformed();
        if (inner === 2) {
          if (!tagIs("dict")) throw malformed();
          break;
        }
        if (inner !== 1 || !tagIs("key")) throw malformed();
        const key = readLeafText(nameStart, nameEnd);
        if (key === "Track ID") {
          const n = readIntValue();
          if (n !== null) ids.push(String(n));
        } else {
          skipValue();
        }
      }
    }
    return ids;
  }

  function parsePlaylistsArray(): void {
    const open = nextTag();
    if ((open !== 1 && open !== 3) || !tagIs("array")) throw malformed();
    if (open === 3) return;
    while (true) {
      const k = nextTag();
      if (k === 0) throw malformed();
      if (k === 2) {
        if (!tagIs("array")) throw malformed();
        break;
      }
      if (!tagIs("dict")) throw malformed();
      if (k === 3) continue;

      let name = "";
      let skip = false;
      let trackIds: string[] = [];

      while (true) {
        const kk = nextTag();
        if (kk === 0) throw malformed();
        if (kk === 2) {
          if (!tagIs("dict")) throw malformed();
          break;
        }
        if (kk !== 1 || !tagIs("key")) throw malformed();
        const key = readLeafText(nameStart, nameEnd);
        switch (key) {
          case "Name":
            name = readStringValue().trim();
            break;
          case "Master":
          case "Folder":
            if (readBoolValue()) skip = true;
            break;
          case "Visible":
            if (!readBoolValue()) skip = true;
            break;
          case "Distinguished Kind":
          case "Smart Info":
            skip = true;
            skipValue();
            break;
          case "Playlist Items":
            trackIds = parsePlaylistItems();
            break;
          default:
            skipValue();
            break;
        }
      }

      if (!skip && name) {
        rawPlaylists.push({ name, trackIds });
      }
    }
  }

  const root = nextTag();
  if (root !== 1 || !tagIs("plist")) throw malformed();
  const topDict = nextTag();
  if ((topDict !== 1 && topDict !== 3) || !tagIs("dict")) throw malformed();
  if (topDict === 1) {
    while (true) {
      const k = nextTag();
      if (k === 0) throw malformed();
      if (k === 2) {
        if (!tagIs("dict")) throw malformed();
        break;
      }
      if (k !== 1 || !tagIs("key")) throw malformed();
      const key = readLeafText(nameStart, nameEnd);
      if (key === "Tracks") parseTracksDict();
      else if (key === "Playlists") parsePlaylistsArray();
      else skipValue();
    }
  }
  const endPlist = nextTag();
  if (endPlist !== 2 || !tagIs("plist")) throw malformed();

  const out: ImportedPlaylist[] = [];
  for (const pl of rawPlaylists) {
    const tracks: ImportedTrack[] = [];
    for (const id of pl.trackIds) {
      const entry = tracksById.get(id);
      if (entry) tracks.push(entry.track);
    }
    out.push({ name: pl.name, liked: false, tracks });
  }

  // Apple Music flags favorites on each track because the built-in Favorite Songs list is a smart/distinguished playlist
  const favTracks: ImportedTrack[] = [];
  for (const entry of tracksById.values()) {
    if (entry.loved) favTracks.push(entry.track);
  }
  if (favTracks.length > 0) {
    out.push({ name: "Favorites", liked: true, tracks: favTracks });
  }

  return out;
}

// --- Strict XSPF reader ---

function localTagName(raw: string): string {
  const colon = raw.indexOf(":");
  return colon >= 0 ? raw.slice(colon + 1) : raw;
}

function parseXspf(xml: string, fileName: string): ImportedPlaylist[] {
  const len = xml.length;
  let pos = 0;
  const stack: string[] = [];
  let playlistTitle: string | null = null;
  const tracks: ImportedTrack[] = [];
  let cur: {
    title: string | null;
    creator: string | null;
    album: string | null;
    secs: number | null;
    isrc: string | null;
    location: string | null;
    uri: string | null;
  } | null = null;
  let textBuf = "";
  let sawPlaylist = false;

  while (pos < len) {
    const lt = xml.indexOf("<", pos);
    if (lt === -1) break;
    if (lt > pos && stack.length > 0) {
      textBuf += xml.slice(pos, lt);
    }
    // CDATA
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end === -1) throw new Error("This XSPF playlist file is incomplete or malformed.");
      textBuf += xml.slice(lt + 9, end);
      pos = end + 3;
      continue;
    }
    // comment
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end === -1) throw new Error("This XSPF playlist file is incomplete or malformed.");
      pos = end + 3;
      continue;
    }
    // processing instruction or DOCTYPE
    const ch1 = xml.charCodeAt(lt + 1);
    if (ch1 === 63 || ch1 === 33) {
      const gt = xml.indexOf(">", lt + 2);
      if (gt === -1) throw new Error("This XSPF playlist file is incomplete or malformed.");
      pos = gt + 1;
      continue;
    }

    const gt = xml.indexOf(">", lt + 1);
    if (gt === -1) throw new Error("This XSPF playlist file is incomplete or malformed.");
    pos = gt + 1;

    if (ch1 === 47) {
      let endName = lt + 2;
      while (endName < gt && xml.charCodeAt(endName) > 32) endName++;
      const name = localTagName(xml.slice(lt + 2, endName));
      const expected = stack.pop();
      if (expected !== name) {
        throw new Error("This XSPF playlist file is incomplete or malformed.");
      }
      const val = unescapeXml(textBuf).trim();
      textBuf = "";

      const parent = stack[stack.length - 1];
      if (parent === "playlist" && name === "title" && val) {
        playlistTitle = val;
      } else if (cur && parent === "track") {
        if (name === "title" && val) cur.title = val;
        else if (name === "creator" && val) cur.creator = val;
        else if (name === "album" && val) cur.album = val;
        else if (name === "duration") cur.secs = parseMs(val);
        else if (name === "isrc") cur.isrc = cleanIsrc(val);
        else if (name === "location" && val && !cur.location) cur.location = val;
        else if (name === "identifier" && val && !cur.uri) cur.uri = val;
      } else if (name === "track" && cur) {
        const title = cur.title ?? (cur.location ? titleFromLocation(cur.location) : "");
        if (title || cur.location) {
          tracks.push({
            title,
            artists: cur.creator ? [cur.creator] : [],
            album: cur.album,
            secs: cur.secs,
            isrc: cur.isrc,
            location: cur.location,
            uri: cur.uri,
          });
        }
        cur = null;
      }
      continue;
    }

    const self = xml.charCodeAt(gt - 1) === 47;
    let endName = lt + 1;
    const limit = self ? gt - 1 : gt;
    while (endName < limit && xml.charCodeAt(endName) > 32) endName++;
    const name = localTagName(xml.slice(lt + 1, endName));
    if (stack.length === 0 && name === "playlist") sawPlaylist = true;
    textBuf = "";

    if (!self) {
      if (name === "track" && stack[stack.length - 1] === "trackList") {
        cur = { title: null, creator: null, album: null, secs: null, isrc: null, location: null, uri: null };
      }
      stack.push(name);
    }
  }

  if (!sawPlaylist || stack.length !== 0) {
    throw new Error("This XSPF playlist file is incomplete or malformed.");
  }

  return [{ name: playlistTitle || fileStem(fileName), liked: false, tracks }];
}

// --- Spotify JSON ---

function parseSpotifyJson(text: string): ImportedPlaylist[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("This JSON file is incomplete or damaged. Try exporting it again from Spotify.");
  }

  if (Array.isArray(data)) {
    const first = data[0];
    if (first && typeof first === "object") {
      const obj = first as Record<string, unknown>;
      if ("master_metadata_track_name" in obj || ("endTime" in obj && "trackName" in obj)) {
        throw new Error(
          "This looks like Spotify streaming history, not a playlist export. Choose Playlist1.json or YourLibrary.json from the Spotify Account Data folder instead.",
        );
      }
      if ("Track Identifier" in obj || "Playlist Item Identifiers" in obj) {
        throw new Error(
          "Apple privacy JSON exports split tracks and playlists across separate files. In Apple Music, use File > Library > Export Library or Export Playlist as XML instead.",
        );
      }
    }
    throw new Error(
      "Could not recognize this JSON file. For Spotify, choose Playlist1.json or YourLibrary.json from the Spotify Account Data folder.",
    );
  }

  if (!data || typeof data !== "object") {
    throw new Error(
      "Could not recognize this JSON file. For Spotify, choose Playlist1.json or YourLibrary.json from the Spotify Account Data folder.",
    );
  }

  const root = data as Record<string, unknown>;

  if (Array.isArray(root.playlists)) {
    const out: ImportedPlaylist[] = [];
    for (const raw of root.playlists) {
      if (!raw || typeof raw !== "object") continue;
      const pl = raw as Record<string, unknown>;
      const name = cleanText(pl.name) ?? "Untitled Playlist";
      const items = Array.isArray(pl.items) ? pl.items : [];
      const tracks: ImportedTrack[] = [];
      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const tr = (item as Record<string, unknown>).track;
        if (!tr || typeof tr !== "object") continue;
        const t = tr as Record<string, unknown>;
        const title = cleanText(t.trackName);
        if (!title) continue;
        const artist = cleanText(t.artistName);
        tracks.push({
          title,
          artists: artist ? [artist] : [],
          album: cleanText(t.albumName),
          secs: null,
          isrc: null,
          location: null,
          uri: cleanText(t.trackUri),
        });
      }
      out.push({ name, liked: false, tracks });
    }
    return out;
  }

  if (Array.isArray(root.tracks)) {
    const tracks: ImportedTrack[] = [];
    for (const raw of root.tracks) {
      if (!raw || typeof raw !== "object") continue;
      const t = raw as Record<string, unknown>;
      const title = cleanText(t.track);
      if (!title) continue;
      const artist = cleanText(t.artist);
      tracks.push({
        title,
        artists: artist ? [artist] : [],
        album: cleanText(t.album),
        secs: null,
        isrc: null,
        location: null,
        uri: cleanText(t.uri),
      });
    }
    return [{ name: "Liked Songs", liked: true, tracks }];
  }

  throw new Error(
    "Could not recognize this JSON file. For Spotify, choose Playlist1.json or YourLibrary.json from the Spotify Account Data folder.",
  );
}

// --- RFC 4180 CSV / TSV parser ---

function parseDelimitedTable(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  const len = text.length;

  for (let i = 0; i < len; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < len && text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === sep) {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && i + 1 < len && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }

  // an open quote would have swallowed every later song into one title
  if (inQuotes) throw new Error("This file is damaged: a quote is never closed. Export it again and try once more.");

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== "") rows.push(row);
  }

  return rows;
}

function headerIndex(headers: string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (let i = 0; i < headers.length; i++) {
    const key = headers[i].trim().toLowerCase();
    if (key && !m.has(key)) m.set(key, i);
  }
  return m;
}

// --- Apple Music TXT ---

function parseAppleTxt(text: string, fileName: string): ImportedPlaylist[] {
  // Apple never quotes a field: a quote is part of the title
  const rows = text.split(/\r\n|\r|\n/).filter(Boolean).map((line) => line.split("\t"));
  if (rows.length < 1) {
    throw new Error("This file is empty. Export a playlist from Apple Music and try again.");
  }
  const cols = headerIndex(rows[0]);
  let iName = cols.get("name");
  let iArtist = cols.get("artist");
  let iAlbum = cols.get("album");
  let iTime = cols.get("time");
  let iLocation = cols.get("location");

  // Apple Music TXT uses the app's UI language for headers, but keeps a fixed 31-column layout
  if (iName === undefined && rows[0].length >= 25) {
    iName = 0;
    iArtist = 1;
    iAlbum = 3;
    iTime = 11;
    iLocation = rows[0].length > 30 ? 30 : undefined;
  }

  if (iName === undefined) {
    throw new Error(
      "Could not recognize this tab-separated file. In Apple Music, export a playlist with File > Library > Export Playlist as Unicode Text or XML.",
    );
  }

  const tracks: ImportedTrack[] = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const location = iLocation !== undefined ? cleanText(row[iLocation]) : null;
    const title = cleanText(row[iName]) ?? (location ? titleFromLocation(location) : null);
    if (!title) continue;
    const artist = iArtist !== undefined ? cleanText(row[iArtist]) : null;
    tracks.push({
      title,
      artists: artist ? [artist] : [],
      album: iAlbum !== undefined ? cleanText(row[iAlbum]) : null,
      secs: iTime !== undefined ? parseSecs(row[iTime]) : null,
      isrc: null,
      location,
      uri: null,
    });
  }

  return [{ name: fileStem(fileName), liked: false, tracks }];
}

// --- CSV formats: Exportify (old, new, translated), TuneMyMusic, Soundiiz ---

function parseCsv(text: string, fileName: string): ImportedPlaylist[] {
  const rows = parseDelimitedTable(text, ",");
  if (rows.length < 1) {
    throw new Error("This file is empty. Export a playlist and try again.");
  }

  const headers = rows[0];
  const cols = headerIndex(headers);

  // 1. TuneMyMusic CSV: Track name, Artist name, Album, Playlist name, Type, ISRC, <Service> - id
  if (cols.has("track name") && cols.has("playlist name")) {
    return parseTuneMyMusic(rows, headers, cols, fileName);
  }

  // 2. Soundiiz CSV: title, artist, album, isrc, platform, trackId, duration, ...
  if (
    cols.has("title") &&
    cols.has("artist") &&
    (cols.has("album") || cols.has("isrc") || cols.has("duration") || cols.has("platform") || cols.has("trackid"))
  ) {
    return parseSoundiizCsv(rows, cols, fileName);
  }

  // 3. Exportify (watsonbox or pavelkomarov, English old & new)
  if (cols.has("track name") && (cols.has("artist name(s)") || cols.has("artist name"))) {
    return parseExportifyEnglish(rows, cols, fileName);
  }

  // 4. Translated Exportify (watsonbox since 2024-08): 19+ columns and cell 0 starts with spotify:track: (or spotify:local:)
  if (headers.length >= 19 && hasSpotifyTrackUri(rows)) {
    return parseExportifyTranslated(rows, cols, fileName);
  }

  throw new Error(
    "Could not recognize this CSV file. Export your playlists with Exportify, TuneMyMusic, or Soundiiz, or use Spotify Account Data JSON or Apple Music XML.",
  );
}

function hasSpotifyTrackUri(rows: string[][]): boolean {
  for (let r = 1; r < rows.length; r++) {
    const first = rows[r][0]?.trim() ?? "";
    if (!first) continue;
    return first.startsWith("spotify:track:") || first.startsWith("spotify:local:");
  }
  return false;
}

function parseTuneMyMusic(
  rows: string[][],
  headers: string[],
  cols: Map<string, number>,
  fileName: string,
): ImportedPlaylist[] {
  const iTitle = cols.get("track name")!;
  const iArtist = cols.get("artist name");
  const iAlbum = cols.get("album");
  const iPlaylist = cols.get("playlist name")!;
  const iType = cols.get("type");
  const iIsrc = cols.get("isrc");

  let iId: number | undefined;
  let idPrefix = "";
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i].trim().toLowerCase();
    if (h.endsWith(" - id")) {
      iId = i;
      idPrefix = h.slice(0, -5).trim();
      break;
    }
  }

  // Map keeps playlist insertion order and is safe when a playlist is named "__proto__"
  const groups = new Map<string, ImportedPlaylist>();
  const fallbackName = fileStem(fileName);

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const title = cleanText(row[iTitle]);
    if (!title) continue;
    const rawType = iType !== undefined ? (row[iType]?.trim().toLowerCase() ?? "") : "";
    const liked = rawType === "favorite" || rawType === "favorites";
    const plName = liked ? "Favorites" : (cleanText(row[iPlaylist]) ?? fallbackName);
    const key = liked ? "\0liked" : `p\0${plName}`;

    let group = groups.get(key);
    if (!group) {
      group = { name: plName, liked, tracks: [] };
      groups.set(key, group);
    }

    const artistRaw = iArtist !== undefined ? cleanText(row[iArtist]) : null;
    const rawId = iId !== undefined ? cleanText(row[iId]) : null;
    const uri = rawId ? (idPrefix ? `${idPrefix}:track:${rawId}` : rawId) : null;

    group.tracks.push({
      title,
      artists: artistRaw ? splitDelimited(artistRaw, ", ") : [],
      album: iAlbum !== undefined ? cleanText(row[iAlbum]) : null,
      secs: null,
      isrc: iIsrc !== undefined ? cleanIsrc(row[iIsrc]) : null,
      location: null,
      uri,
    });
  }

  return [...groups.values()];
}

function parseSoundiizCsv(rows: string[][], cols: Map<string, number>, fileName: string): ImportedPlaylist[] {
  const iTitle = cols.get("title")!;
  const iArtist = cols.get("artist")!;
  const iAlbum = cols.get("album");
  const iIsrc = cols.get("isrc");
  const iDuration = cols.get("duration");
  const iUrl = cols.get("url");
  const iPlatform = cols.get("platform");
  const iTrackId = cols.get("trackid");

  const tracks: ImportedTrack[] = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const title = cleanText(row[iTitle]);
    if (!title) continue;
    const artistRaw = cleanText(row[iArtist]);
    const url = iUrl !== undefined ? cleanText(row[iUrl]) : null;
    const platform = iPlatform !== undefined ? cleanText(row[iPlatform]) : null;
    const trackId = iTrackId !== undefined ? cleanText(row[iTrackId]) : null;
    const uri = url ?? (platform && trackId ? `${platform}:track:${trackId}` : trackId);

    tracks.push({
      title,
      artists: artistRaw ? splitDelimited(artistRaw, ", ") : [],
      album: iAlbum !== undefined ? cleanText(row[iAlbum]) : null,
      secs: iDuration !== undefined ? parseSecs(row[iDuration]) : null,
      isrc: iIsrc !== undefined ? cleanIsrc(row[iIsrc]) : null,
      location: null,
      uri,
    });
  }

  return [{ name: fileStem(fileName), liked: false, tracks }];
}

function exportifyPlaylistMeta(fileName: string): { name: string; liked: boolean } {
  const name = fileStem(fileName, true);
  if (name.toLowerCase() === "liked songs") return { name: "Liked Songs", liked: true };
  return { name, liked: false };
}

function parseExportifyEnglish(rows: string[][], cols: Map<string, number>, fileName: string): ImportedPlaylist[] {
  const iTitle = cols.get("track name")!;
  const iArtist = cols.get("artist name(s)") ?? cols.get("artist name")!;
  const iAlbum = cols.get("album name");
  const iDur = cols.get("track duration (ms)") ?? cols.get("duration (ms)");
  const iIsrc = cols.get("isrc");
  const iUri = cols.get("track uri") ?? cols.get("track id") ?? cols.get("spotify id");

  // pavelkomarov (exportify.net) uses "Duration (ms)" / "Release Date" / "Track ID" / "Spotify ID" and joins
  // artists with ";" (except its 2024-09 format with "Track ID" and no "Explicit", which used ",")
  const isNet =
    cols.has("duration (ms)") || cols.has("release date") || cols.has("track id") || cols.has("spotify id");
  const isNetComma = isNet && cols.has("track id") && !cols.has("explicit");

  const tracks: ImportedTrack[] = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const title = cleanText(row[iTitle], true);
    if (!title) continue;
    const artistRaw = cleanText(row[iArtist], true);
    let artists: string[] = [];
    if (artistRaw) {
      if (isNet) {
        artists = isNetComma ? splitDelimited(artistRaw, ",") : splitDelimited(artistRaw, ";");
      } else {
        artists = splitEscapedComma(artistRaw);
      }
    }
    const rawUri = iUri !== undefined ? cleanText(row[iUri], true) : null;
    const uri = rawUri && !rawUri.includes(":") && (cols.has("track id") || cols.has("spotify id"))
      ? `spotify:track:${rawUri}`
      : rawUri;

    tracks.push({
      title,
      artists,
      album: iAlbum !== undefined ? cleanText(row[iAlbum], true) : null,
      secs: iDur !== undefined ? parseMs(cleanText(row[iDur], true)) : null,
      isrc: iIsrc !== undefined ? cleanIsrc(row[iIsrc]) : null,
      location: null,
      uri,
    });
  }

  const meta = exportifyPlaylistMeta(fileName);
  return [{ ...meta, tracks }];
}

function parseExportifyTranslated(rows: string[][], cols: Map<string, number>, fileName: string): ImportedPlaylist[] {
  // watsonbox fixed order for columns 0..12; ISRC stays untranslated in every locale (fallback column 16)
  const iIsrc = cols.get("isrc") ?? 16;
  const tracks: ImportedTrack[] = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const title = cleanText(row[1], true);
    if (!title) continue;
    const artistRaw = cleanText(row[3], true);
    tracks.push({
      title,
      artists: artistRaw ? splitEscapedComma(artistRaw) : [],
      album: cleanText(row[5], true),
      secs: parseMs(cleanText(row[12], true)),
      isrc: cleanIsrc(row[iIsrc]),
      location: null,
      uri: cleanText(row[0], true),
    });
  }

  const meta = exportifyPlaylistMeta(fileName);
  return [{ ...meta, tracks }];
}

// --- M3U / M3U8 ---

// a playlist file is untrusted; these are far above any real one
export const M3U_MAX_BYTES = 10 * 1024 * 1024;
const M3U_MAX_LINES = 100_000;
const M3U_MAX_LINE = 4096;
// "http://", "rtsp://", "mms://": anything with a scheme except file://. One letter is a Windows drive
const STREAM = /^(?!file:)[a-z][a-z0-9+.-]+:\/\//i;

function parseM3u(text: string, fileName: string): ImportedPlaylist[] {
  const lines = text.split(/\r\n|\n|\r/, M3U_MAX_LINES + 1);
  if (lines.length > M3U_MAX_LINES) throw new Error(`This playlist has more than ${M3U_MAX_LINES} lines. Split it and try again.`);
  let streams = 0;
  let name: string | null = null;
  let pending: { title: string; artists: string[]; secs: number | null } | null = null;
  const tracks: ImportedTrack[] = [];

  for (const raw of lines) {
    const line = raw.trim();
    // no path or tag is this long; a control byte means it is not a text playlist
    if (!line || line.length > M3U_MAX_LINE || line.includes("\0")) continue;
    if (line.startsWith("#")) {
      if (line.toUpperCase().startsWith("#PLAYLIST:")) {
        const val = line.slice(10).trim();
        if (val) name = val;
      } else if (line.toUpperCase().startsWith("#EXTINF:")) {
        const rest = line.slice(8);
        const comma = rest.indexOf(",");
        const durStr = (comma >= 0 ? rest.slice(0, comma) : rest).trim();
        const display = (comma >= 0 ? rest.slice(comma + 1) : "").trim();
        // #EXTINF duration can have key=value attributes after the seconds
        const durNum = Number.parseFloat(durStr);
        const secs = Number.isFinite(durNum) && durNum > 0 ? Math.round(durNum) : null;
        let title = display;
        let artists: string[] = [];
        const dash = display.indexOf(" - ");
        if (dash > 0 && dash + 3 < display.length) {
          const a = display.slice(0, dash).trim();
          const t = display.slice(dash + 3).trim();
          if (a && t) {
            artists = [a];
            title = t;
          }
        }
        pending = { title, artists, secs };
      }
      continue;
    }

    const location = line;
    if (STREAM.test(location)) {
      streams++;
      pending = null;
      continue;
    }
    const title = pending?.title || titleFromLocation(location);
    tracks.push({
      title,
      artists: pending?.artists ?? [],
      album: null,
      secs: pending?.secs ?? null,
      isrc: null,
      location,
      uri: null,
    });
    pending = null;
  }

  return [{ name: name || fileStem(fileName), liked: false, tracks, streams }];
}

const AUDIO_EXT = /\.(?:mp3|flac|m4a|m4p|aac|ogg|opus|wav|aiff?|alac|wma|wv)$/i;

function looksLikePlainM3u(text: string): boolean {
  const lines = text.split(/\r\n|\n|\r/);
  let paths = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (!AUDIO_EXT.test(line)) return false;
    paths++;
    if (paths >= 10) break;
  }
  return paths > 0;
}

// --- Format detection & entry point ---

function looksLikeHtml(probe: string): boolean {
  const low = probe.toLowerCase();
  if (low.startsWith("<!doctype html") || low.startsWith("<html")) return true;
  if (low.includes("<html") && (low.includes("<head") || low.includes("<body"))) return true;
  return false;
}

function firstLine(text: string, start: number): string {
  const end = Math.min(text.length, start + 4096);
  for (let i = start; i < end; i++) {
    const c = text.charCodeAt(i);
    if (c === 10 || c === 13) return text.slice(start, i);
  }
  return text.slice(start, end);
}

/** Detect the export format from file content and return its playlists. */
export function parseExport(name: string, bytes: Uint8Array): ImportedPlaylist[] {
  const m3u = /\.m3u8?$/i.test(name);
  if (m3u && bytes.length > M3U_MAX_BYTES) throw new Error("This playlist file is too large to be a playlist (over 10 MB).");
  const text = decodeText(bytes);
  const start = firstNonSpace(text);
  if (start >= text.length) {
    throw new Error("This file is empty. Export a playlist from Apple Music or Spotify and try again.");
  }

  const probe = text.slice(start, start + 2048);

  if (looksLikeHtml(probe)) {
    throw new Error(
      "This file looks like a web page (HTML), not a playlist export. Make sure you saved the exported playlist file rather than a web page.",
    );
  }

  // by its name: an old .m3u can be a bare list of paths with no header
  if (m3u) return parseM3u(text, name);

  // XML formats: Apple Music plist or XSPF
  if (probe[0] === "<") {
    if (probe.includes("<plist") || probe.includes("<!DOCTYPE plist")) {
      return parseApplePlist(text);
    }
    if (probe.includes("<playlist")) {
      return parseXspf(text, name);
    }
    throw new Error(
      "Could not recognize this XML file. Export a Library or Playlist XML from Apple Music, or an XSPF playlist.",
    );
  }

  // JSON formats: Spotify Playlist*.json or YourLibrary.json
  if (probe[0] === "{" || probe[0] === "[") {
    return parseSpotifyJson(text);
  }

  const line0 = firstLine(text, start);
  const line0Upper = line0.trim().toUpperCase();

  // M3U / M3U8 with directives
  if (line0Upper.startsWith("#EXTM3U") || line0Upper.startsWith("#EXTINF:") || line0Upper.startsWith("#PLAYLIST:")) {
    return parseM3u(text, name);
  }

  // Apple Music tab-separated TXT
  if (line0.includes("\t")) {
    const tabCount = line0.split("\t").length - 1;
    if (tabCount >= 3) {
      return parseAppleTxt(text, name);
    }
  }

  // CSV formats (Exportify, TuneMyMusic, Soundiiz)
  if (line0.includes(",")) {
    return parseCsv(text, name);
  }

  // Headerless M3U (plain list of audio file paths)
  if (looksLikePlainM3u(text)) {
    return parseM3u(text, name);
  }

  throw new Error(
    "Unsupported file format. Choose an export from Spotify (Playlist1.json, YourLibrary.json, or Exportify CSV), Apple Music (Library XML or TXT), TuneMyMusic, Soundiiz, M3U, or XSPF.",
  );
}

// --- Normalization and version detection ---

const VERSION_MARKERS = [
  "live",
  "remix",
  "acoustic",
  "instrumental",
  "demo",
  "karaoke",
  "cover",
  "edit",
  "extended",
  "sped up",
  "slowed",
] as const;

function cleanFragmentWords(s: string): string {
  return (
    " " +
    s
      .normalize("NFKD")
      .replace(/\p{M}+/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim() +
    " "
  );
}

function collectVersions(fragment: string, found: Set<string>): void {
  const padded = cleanFragmentWords(fragment);
  if (padded === "  ") return;
  for (const v of VERSION_MARKERS) {
    if (padded.includes(` ${v} `)) found.add(v);
  }
}

function hasAnyVersion(fragment: string): boolean {
  const padded = cleanFragmentWords(fragment);
  if (padded === "  ") return false;
  for (const v of VERSION_MARKERS) {
    if (padded.includes(` ${v} `)) return true;
  }
  return false;
}

const REMASTER_NOISE = new Set([
  "remaster",
  "remastered",
  "version",
  "edition",
  "digital",
  "mono",
  "stereo",
  "mix",
  "deluxe",
  "anniversary",
  "special",
  "super",
  "reissue",
  "bonus",
  "original",
  "album",
  "single",
  "hd",
]);

function isRemasterFragment(fragment: string): boolean {
  const words = fragment
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (words.length === 0) return false;
  let sawRemaster = false;
  for (const w of words) {
    if (w === "remaster" || w === "remastered") {
      sawRemaster = true;
    } else if (/^\d{4}$/.test(w) || REMASTER_NOISE.has(w)) {
      continue;
    } else {
      return false;
    }
  }
  return sawRemaster;
}

function isFeatFragment(fragment: string): boolean {
  const low = fragment.trim().toLowerCase();
  return (
    low.startsWith("feat.") ||
    low.startsWith("feat ") ||
    low.startsWith("ft.") ||
    low.startsWith("ft ") ||
    low.startsWith("featuring ") ||
    low.startsWith("with ")
  );
}

const NON_ASCII = /[^\x00-\x7f]/;

function foldCaseAndMarks(s: string): string {
  // NFKD + combining mark removal is a no-op on plain ASCII
  if (!NON_ASCII.test(s)) return s.toLowerCase();
  return s.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase();
}

/** Version markers found in bracket groups or after " - ", returned as a canonical sorted key. */
export function versionKey(title: string): string {
  if (!title.includes("(") && !title.includes("[") && !title.includes(" - ") && !title.includes(" – ") && !title.includes(" — ")) {
    return "";
  }
  const found = new Set<string>();
  // Bracket groups (...) and [...]
  for (let i = 0; i < title.length; i++) {
    const open = title[i];
    if (open === "(" || open === "[") {
      const close = open === "(" ? ")" : "]";
      const end = title.indexOf(close, i + 1);
      if (end > i) {
        collectVersions(title.slice(i + 1, end), found);
        i = end;
      }
    }
  }
  // Dash tail after " - ", " – ", or " — "
  const dash = findDashTail(title);
  if (dash !== -1) {
    collectVersions(title.slice(dash + 3), found);
  }
  if (found.size === 0) return "";
  return [...found].sort().join("|");
}

function findDashTail(s: string): number {
  for (let i = 1; i + 2 < s.length; i++) {
    if (s[i - 1] === " " && s[i + 1] === " ") {
      const c = s[i];
      if (c === "-" || c === "–" || c === "—") return i - 1;
    }
  }
  return -1;
}

function stripInlineFeat(s: string): string {
  const m = /\s+(?:feat\.?|ft\.?|featuring)\s+/i.exec(s);
  if (!m) return s;
  const from = m.index;
  // Stop before a bracket group or dash tail so "(Live)" or "- Remix" stays
  let end = s.length;
  for (let i = from + m[0].length; i < s.length; i++) {
    const c = s[i];
    if (c === "(" || c === "[") {
      end = i;
      break;
    }
    if (c === " " && i + 2 < s.length && (s[i + 1] === "-" || s[i + 1] === "–" || s[i + 1] === "—") && s[i + 2] === " ") {
      end = i;
      break;
    }
  }
  return s.slice(0, from) + s.slice(end);
}

/** Normalize a title or album for matching: NFKD, no marks, drop feat/remaster, keep version markers and non-Latin text. */
export function norm(s: string): string {
  const raw = s.trim();
  if (!raw) return "";

  let cur = foldCaseAndMarks(raw);

  // Drop bracketed feat/with groups and bracketed remaster groups, but never strip version markers
  if (cur.includes("(") || cur.includes("[")) {
    cur = cur.replace(/\(([^()]*)\)|\[([^\[\]]*)\]/g, (m, a: string | undefined, b: string | undefined) => {
      const inner = a ?? b ?? "";
      if (isFeatFragment(inner) && !hasAnyVersion(inner)) return " ";
      if (isRemasterFragment(inner) && !hasAnyVersion(inner)) return " ";
      return m;
    });
  }

  // Drop unbracketed feat./ft./featuring groups
  if (cur.includes("feat") || cur.includes("ft")) {
    cur = stripInlineFeat(cur);
  }

  // Drop trailing remaster dash tails (may appear after another segment)
  if (cur.includes("remaster")) {
    while (true) {
      let lastDash = -1;
      for (let i = cur.length - 3; i >= 0; i--) {
        if (cur[i] === " " && cur[i + 2] === " ") {
          const c = cur[i + 1];
          if (c === "-" || c === "–" || c === "—") {
            lastDash = i;
            break;
          }
        }
      }
      if (lastDash === -1) break;
      const tail = cur.slice(lastDash + 3);
      if (isRemasterFragment(tail) && !hasAnyVersion(tail)) {
        cur = cur.slice(0, lastDash);
      } else {
        break;
      }
    }
  }

  if (cur.includes("&")) cur = cur.replace(/&/g, " and ");
  cur = cur
    .replace(/['’`]/g, "")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Keep the original when stripping punctuation would empty the string (e.g. "!!!")
  return cur || raw.toLowerCase();
}

function normArtist(s: string): string {
  const raw = s.trim();
  if (!raw) return "";
  let cur = foldCaseAndMarks(raw);
  if (cur.includes("&")) cur = cur.replace(/&/g, " and ");
  cur = cur
    .replace(/['’`]/g, "")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cur || raw.toLowerCase();
}

function normPath(raw: string): string {
  let s = raw.trim();
  if (/^file:\/\//i.test(s)) {
    s = s.replace(/^file:\/\/localhost/i, "").replace(/^file:\/\//i, "");
    try {
      s = decodeURIComponent(s);
    } catch {
      // keep raw path if percent-encoding is malformed
    }
    // Windows file:///C:/... becomes /C:/...; drop the leading slash before drive letter
    if (/^\/[a-zA-Z]:\//.test(s)) s = s.slice(1);
  }
  return s.replace(/\\/g, "/").toLowerCase();
}

// --- Library matching ---

const isRelative = (np: string) => !/^(\/|[a-z]:|[a-z][a-z0-9+.-]+:)/.test(np);
const dropDots = (np: string) => np.replace(/^(\.\.?\/)+/, "");

// A web view is not told which folder a playlist file is in, so relative entries say it themselves: the
// folders under which two or more of them are library files, the most agreed one first.
// Only library paths are compared; nothing on disk is opened
function playlistFolders(wanted: ImportedTrack[], paths: Iterable<string>): string[] {
  // shortcut: the first 500 relative entries decide; a playlist spread over more folders than that does not exist
  const rels: string[] = [];
  for (const w of wanted) {
    if (rels.length >= 500) break;
    const np = w.location ? normPath(w.location) : "";
    if (np && isRelative(np)) rels.push(dropDots(np));
  }
  if (rels.length < 2) return [];
  const fileOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);
  const byName = new Map<string, string[]>(rels.map((r) => [fileOf(r), []]));
  for (const p of paths) byName.get(fileOf(p))?.push(p);
  const votes = new Map<string, number>();
  for (const rel of rels) {
    for (const p of byName.get(fileOf(rel))!) {
      if (!p.endsWith(`/${rel}`)) continue;
      const folder = p.slice(0, p.length - rel.length);
      votes.set(folder, (votes.get(folder) ?? 0) + 1);
    }
  }
  return [...votes]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([folder]) => folder);
}

type IndexedTrack = {
  track: Track;
  index: number;
  normTitle: string;
  versions: string;
  normAlbum: string;
  artistKeys: string[];
};

// The full artist tag plus each credited name in it: "Sam Smith feat. Kim Petras" and "Sam Smith & Kim Petras" both give "sam smith"
// Whole names only, so "Air" never matches "Air Supply"
function artistKeys(raw: string | null): string[] {
  if (!raw) return [];
  const keys = [normArtist(raw)];
  if (/[,;&/]|feat|ft\b/i.test(raw)) {
    for (const part of stripInlineFeat(raw).split(/[,;&/]/)) keys.push(normArtist(part));
  }
  return keys.filter(Boolean);
}

const artistMatches = (wantedFirst: string, c: IndexedTrack) => c.artistKeys.includes(wantedFirst);

// Banded Levenshtein distance with early exit once every cell in a row exceeds maxDist
let rowA = new Int32Array(256);
let rowB = new Int32Array(256);

function boundedLevenshtein(a: string, b: string, maxDist: number): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (m === 0) return n;
  if (n === 0) return m;

  // shared rows: one artist can have thousands of songs, and an allocation per pair costs more than the comparison
  if (rowA.length <= n) {
    rowA = new Int32Array(n + 1);
    rowB = new Int32Array(n + 1);
  }
  let prev = rowA;
  let curr = rowB;
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const lo = Math.max(1, i - maxDist);
    const hi = Math.min(n, i + maxDist);
    if (lo > 1) curr[lo - 1] = maxDist + 1;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);

    for (let j = lo; j <= hi; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      const v = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
      curr[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (hi < n) curr[hi + 1] = maxDist + 1;
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n];
}

function titleSimilarity(a: string, b: string, minSim: number): number {
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 0;
  const maxDist = Math.floor(maxLen * (1 - minSim) + 1e-9);
  if (maxDist <= 0 || Math.abs(a.length - b.length) > maxDist) return 0;
  const dist = boundedLevenshtein(a, b, maxDist);
  if (dist > maxDist) return 0;
  return 1 - dist / maxLen;
}

function pickBest(candidates: IndexedTrack[], wantedAlbum: string, wantedSecs: number | null): IndexedTrack {
  let best = candidates[0];
  let bestAlbum = wantedAlbum !== "" && best.normAlbum === wantedAlbum;
  let bestDiff = wantedSecs !== null && wantedSecs > 0 && best.track.secs > 0 ? Math.abs(best.track.secs - wantedSecs) : Infinity;

  for (let i = 1; i < candidates.length; i++) {
    const c = candidates[i];
    const sameAlbum = wantedAlbum !== "" && c.normAlbum === wantedAlbum;
    const diff = wantedSecs !== null && wantedSecs > 0 && c.track.secs > 0 ? Math.abs(c.track.secs - wantedSecs) : Infinity;
    if (sameAlbum !== bestAlbum) {
      if (sameAlbum) {
        best = c;
        bestAlbum = true;
        bestDiff = diff;
      }
      continue;
    }
    if (diff < bestDiff) {
      best = c;
      bestDiff = diff;
    }
  }
  return best;
}

function withinSecs(a: number | null, b: number, tol: number): boolean {
  if (a === null || a <= 0 || b <= 0) return true;
  return Math.abs(a - b) <= tol;
}

/** Match imported tracks against the local library, keeping order and duplicates. */
export function matchTracks(wanted: ImportedTrack[], library: Track[]): MatchResult[] {
  if (wanted.length === 0) return [];
  if (library.length === 0) return wanted.map((w) => ({ wanted: w, path: null }));

  const needsPathIndex = wanted.some((w) => w.location !== null);
  const byExactPath = needsPathIndex ? new Map<string, string>() : null;
  // null marks a tail shared by two or more library files (ambiguous)
  const byPathTail = needsPathIndex ? new Map<string, IndexedTrack | null>() : null;
  const byIsrc = new Map<string, IndexedTrack[]>();
  const byTitle = new Map<string, IndexedTrack[]>();
  const byArtist = new Map<string, IndexedTrack[]>();

  for (let i = 0; i < library.length; i++) {
    const track = library[i];
    const indexed: IndexedTrack = {
      track,
      index: i,
      normTitle: norm(track.title),
      versions: versionKey(track.title),
      normAlbum: track.album ? norm(track.album) : "",
      artistKeys: [
        ...new Set([...artistKeys(track.artist), ...(track.album_artist === track.artist ? [] : artistKeys(track.album_artist))]),
      ],
    };

    if (byExactPath && byPathTail) {
      const np = normPath(track.path);
      if (!byExactPath.has(np)) byExactPath.set(np, track.path);
      const segs = np.split("/").filter(Boolean);
      // Index up to 4 trailing path segments so filename or parent/filename tails resolve in O(1)
      const maxDepth = Math.min(segs.length, 4);
      let tail = "";
      for (let d = 1; d <= maxDepth; d++) {
        tail = d === 1 ? segs[segs.length - 1] : `${segs[segs.length - d]}/${tail}`;
        const prev = byPathTail.get(tail);
        if (prev === undefined) byPathTail.set(tail, indexed);
        else if (prev?.track.path !== track.path) byPathTail.set(tail, null);
      }
    }

    const isrc = track.isrc ? cleanIsrc(track.isrc) : null;
    if (isrc) {
      const bucket = byIsrc.get(isrc);
      if (bucket) bucket.push(indexed);
      else byIsrc.set(isrc, [indexed]);
    }

    if (indexed.normTitle) {
      const bucket = byTitle.get(indexed.normTitle);
      if (bucket) bucket.push(indexed);
      else byTitle.set(indexed.normTitle, [indexed]);
    }

    for (const k of indexed.artistKeys) {
      const bucket = byArtist.get(k);
      if (bucket) bucket.push(indexed);
      else byArtist.set(k, [indexed]);
    }
  }

  const results: MatchResult[] = new Array(wanted.length);
  const folders = byExactPath ? playlistFolders(wanted, byExactPath.keys()) : [];

  for (let i = 0; i < wanted.length; i++) {
    const w = wanted[i];

    // 1. Exact path, else unique path tail
    if (w.location && byExactPath && byPathTail) {
      const np = normPath(w.location);
      let exact = byExactPath.get(np);
      if (!exact && isRelative(np)) {
        const rel = dropDots(np);
        for (const folder of folders) if ((exact = byExactPath.get(folder + rel))) break;
      }
      if (exact) {
        results[i] = { wanted: w, path: exact };
        continue;
      }
      const segs = dropDots(np).split("/").filter(Boolean);
      const maxDepth = Math.min(segs.length, 4);
      let tailMatch: string | null = null;
      // Check longest tail first so a shared filename still resolves via its album folder
      for (let d = maxDepth; d >= 1; d--) {
        const tail = segs.slice(segs.length - d).join("/");
        const hit = byPathTail.get(tail);
        if (hit) {
          // "01 Intro.m4a" or "Greatest Hits/01 Intro.m4a" can be another artist's file, so a short tail needs both tags to agree
          const sameTitle = hit.normTitle === norm(w.title);
          const sameArtist = w.artists.length > 0 && artistMatches(normArtist(w.artists[0]), hit);
          const sure = w.artists.length === 0 || (d >= 3 ? sameTitle || sameArtist : sameTitle && sameArtist);
          if (sure) tailMatch = hit.track.path;
          break;
        }
      }
      if (tailMatch) {
        results[i] = { wanted: w, path: tailMatch };
        continue;
      }
    }

    const wAlbum = w.album ? norm(w.album) : "";

    // 2. ISRC equal + length within 5 s (if both known)
    const wIsrc = w.isrc ? cleanIsrc(w.isrc) : null;
    if (wIsrc) {
      const isrcHits = byIsrc.get(wIsrc);
      if (isrcHits) {
        const valid = isrcHits.filter((c) => withinSecs(w.secs, c.track.secs, 5));
        if (valid.length > 0) {
          results[i] = { wanted: w, path: pickBest(valid, wAlbum, w.secs).track.path };
          continue;
        }
      }
    }

    const wTitle = norm(w.title);
    const wVersions = versionKey(w.title);
    const wFirstArtist = w.artists.length > 0 ? normArtist(w.artists[0]) : "";

    // 3. Normalized title + versions + first artist + length within 5 s (or unknown)
    if (wTitle && wFirstArtist) {
      const titleHits = byTitle.get(wTitle);
      if (titleHits) {
        const valid: IndexedTrack[] = [];
        for (let j = 0; j < titleHits.length; j++) {
          const c = titleHits[j];
          if (c.versions !== wVersions) continue;
          if (!withinSecs(w.secs, c.track.secs, 5)) continue;
          if (!artistMatches(wFirstArtist, c)) continue;
          valid.push(c);
        }
        if (valid.length > 0) {
          results[i] = { wanted: w, path: pickBest(valid, wAlbum, w.secs).track.path };
          continue;
        }
      }
    }

    // 4. Near match: same first artist, same version markers, title similarity >= 0.9, length within 3 s
    if (wTitle && wFirstArtist) {
      const artistHits = byArtist.get(wFirstArtist);
      if (artistHits) {
        let bestNear: IndexedTrack | null = null;
        let bestSim = 0;
        let bestAlbum = false;
        let bestDiff = Infinity;

        for (let j = 0; j < artistHits.length; j++) {
          const c = artistHits[j];
          if (c.versions !== wVersions) continue;
          if (!withinSecs(w.secs, c.track.secs, 3)) continue;
          const sim = titleSimilarity(wTitle, c.normTitle, 0.9);
          if (sim < 0.9) continue;

          const sameAlbum = wAlbum !== "" && c.normAlbum === wAlbum;
          const diff = w.secs !== null && w.secs > 0 && c.track.secs > 0 ? Math.abs(c.track.secs - w.secs) : Infinity;

          if (
            !bestNear ||
            sim > bestSim ||
            (sim === bestSim && sameAlbum && !bestAlbum) ||
            (sim === bestSim && sameAlbum === bestAlbum && diff < bestDiff)
          ) {
            bestNear = c;
            bestSim = sim;
            bestAlbum = sameAlbum;
            bestDiff = diff;
          }
        }

        if (bestNear) {
          results[i] = { wanted: w, path: null, near: bestNear.track.path };
          continue;
        }
      }
    }

    // 5. No match
    results[i] = { wanted: w, path: null };
  }

  return results;
}

export type PlaylistImportItem = {
  name: string;
  paths: string[];
  liked: boolean;
};

// Pure merge behind playlists.svelte.ts's importPlaylists so bun test can check Favorites dedup and numbering
export function mergeImportedPlaylists<P extends { id: string; name: string; tracks: string[] }>(
  existing: P[],
  list: PlaylistImportItem[],
  favoritesId: string,
  makeId: () => string,
): { playlists: P[]; firstId: string | null; changed: boolean } {
  if (list.length === 0) return { playlists: existing, firstId: null, changed: false };

  const out: P[] = existing.map((p) => ({ ...p, tracks: [...p.tracks] }));
  const names = new Set(out.map((p) => p.name.toLowerCase()));
  let firstId: string | null = null;
  let changed = false;

  for (const item of list) {
    if (item.liked) {
      let fav = out.find((p) => p.id === favoritesId);
      if (!fav) {
        const seen = new Set<string>();
        const tracks: string[] = [];
        for (const path of item.paths) {
          if (!seen.has(path)) {
            seen.add(path);
            tracks.push(path);
          }
        }
        fav = { id: favoritesId, name: "Favorites", tracks } as P;
        out.push(fav);
        names.add(fav.name.toLowerCase());
        changed = true;
      } else {
        const seen = new Set(fav.tracks);
        const added: string[] = [];
        for (const path of item.paths) {
          if (!seen.has(path)) {
            seen.add(path);
            added.push(path);
          }
        }
        if (added.length > 0) {
          fav.tracks.push(...added);
          changed = true;
        }
      }
      firstId ??= favoritesId;
      continue;
    }

    const base = item.name.trim() || "Imported Playlist";
    let name = base;
    if (names.has(name.toLowerCase())) {
      let n = 2;
      while (names.has(`${base} ${n}`.toLowerCase())) n++;
      name = `${base} ${n}`;
    }
    names.add(name.toLowerCase());

    const id = makeId();
    out.push({ id, name, tracks: [...item.paths] } as P);
    firstId ??= id;
    changed = true;
  }

  return { playlists: out, firstId, changed };
}

