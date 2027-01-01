// @ts-expect-error bun's built-in test module; run with `bun test src/lib` (no @types/bun installed)
import { describe, expect, test } from "bun:test";
// @ts-expect-error no @types/node installed; bun provides node:fs at test time
import { readFileSync } from "node:fs";
import {
  M3U_MAX_BYTES,
  matchTracks,
  mergeImportedPlaylists,
  norm,
  parseExport,
  versionKey,
  type ImportedTrack,
} from "./import";
import type { Track } from "./library.svelte";

declare const process: { env: Record<string, string> };

const readFixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/import/${name}`, import.meta.url)));
const enc = (s: string) => new TextEncoder().encode(s);

const libTrack = (title: string, extra: Partial<Track> = {}): Track => ({
  path: `/music/${title}.flac`,
  title,
  artist: null,
  album_artist: null,
  album: null,
  track_no: null,
  disc: null,
  year: null,
  isrc: null,
  genre: null,
  secs: 0,
  added: 0,
  ...extra,
});

const wantedTrack = (title: string, extra: Partial<ImportedTrack> = {}): ImportedTrack => ({
  title,
  artists: [],
  album: null,
  secs: null,
  isrc: null,
  location: null,
  uri: null,
  ...extra,
});

describe("sample formats", () => {
  test("Spotify Playlist1.json skips non-track items and reads track fields", () => {
    const pls = parseExport("Playlist1.json", readFixture("Playlist1.json"));
    expect(pls).toHaveLength(1);
    expect(pls[0].name).toBe("Road");
    expect(pls[0].liked).toBe(false);
    expect(pls[0].tracks).toEqual([
      {
        title: "Once in a Lifetime - 2005 Remaster",
        artists: ["Talking Heads"],
        album: "Remain in Light (Deluxe Version)",
        secs: null,
        isrc: null,
        location: null,
        uri: "spotify:track:6E1Hf1TZhYFbIXuKwUCAEa",
      },
    ]);
  });

  test("Spotify YourLibrary.json imports liked songs", () => {
    const pls = parseExport("YourLibrary.json", readFixture("YourLibrary.json"));
    expect(pls).toHaveLength(1);
    expect(pls[0].liked).toBe(true);
    expect(pls[0].tracks).toEqual([
      {
        title: "Declare Independence",
        artists: ["Björk"],
        album: "Volta",
        secs: null,
        isrc: null,
        location: null,
        uri: "spotify:track:0000000000000000000001",
      },
    ]);
  });

  test("Exportify 2018 CSV (old format, singular Artist Name)", () => {
    const pls = parseExport("exportify_2018.csv", readFixture("exportify_2018.csv"));
    expect(pls).toHaveLength(1);
    expect(pls[0].liked).toBe(false);
    expect(pls[0].tracks).toEqual([
      {
        title: "Heaven",
        artists: ["Talking Heads"],
        album: "Fear of Music",
        secs: 241,
        isrc: null,
        location: null,
        uri: "spotify:track:6E1Hf1TZhYFbIXuKwUCAEa",
      },
    ]);
  });

  test("Exportify app CSV handles escaped commas in artists and doubled quotes", () => {
    const pls = parseExport("exportify_app_road.csv", readFixture("exportify_app_road.csv"));
    expect(pls).toHaveLength(1);
    expect(pls[0].tracks[0]).toEqual({
      title: 'Say "Hi", again',
      artists: ["Tyler, The Creator", "Frank Ocean"],
      album: "Album, Live",
      secs: 259,
      isrc: "USQX91100001",
      location: null,
      uri: "spotify:track:6E1Hf1TZhYFbIXuKwUCAEa",
    });
  });

  test("Exportify net CSV handles BOM and semicolon-separated artists", () => {
    const pls = parseExport("exportify_net_Road.csv", readFixture("exportify_net_Road.csv"));
    expect(pls).toHaveLength(1);
    expect(pls[0].tracks[0]).toEqual({
      title: "She",
      artists: ["Tyler, The Creator", "Frank Ocean"],
      album: "Goblin",
      secs: 253,
      isrc: "USQX91100001",
      location: null,
      uri: "spotify:track:6E1Hf1TZhYFbIXuKwUCAEa",
    });
  });

  test("Exportify Liked_Songs.csv marks playlist as liked and strips JS undefined/null", () => {
    const csv =
      'Track URI,ISRC,Track Name,Album Name,Artist Name(s),Release Date,Duration (ms)\n' +
      'spotify:track:abc,undefined,"Blue",null,"Joni Mitchell",1971,180000\n';
    const pls = parseExport("Liked_Songs.csv", enc(csv));
    expect(pls).toHaveLength(1);
    expect(pls[0].liked).toBe(true);
    expect(pls[0].name).toBe("Liked Songs");
    expect(pls[0].tracks[0]).toEqual({
      title: "Blue",
      artists: ["Joni Mitchell"],
      album: null,
      secs: 180,
      isrc: null,
      location: null,
      uri: "spotify:track:abc",
    });
  });

  test("Exportify with translated German headers (and Is Playable column) falls back by content", () => {
    const csv =
      '"Track-URI","Track-Name","Künstler-URI(s)","Künstlername(n)","Album-URI","Albumname",' +
      '"Album-Künstler-URI(s)","Album-Künstlername(n)","Veröffentlichungsdatum","Album-Bild-URL",' +
      '"CD-Nummer","Titelnummer","Titeldauer (ms)","Vorschau-URL","Abspielbar","Explizit","Beliebtheit",' +
      '"ISRC","Hinzugefügt von","Hinzugefügt am"\n' +
      '"spotify:track:xyz","Once in a Lifetime","spotify:artist:1","Talking Heads","spotify:album:1","Remain in Light",' +
      '"spotify:artist:1","Talking Heads","1980","","1","4","259000","","true","false","60","USWB19900001","me","2026-01-01"\n';
    const pls = parseExport("meine_liste.csv", enc(csv));
    expect(pls).toHaveLength(1);
    expect(pls[0].name).toBe("meine liste");
    expect(pls[0].tracks[0]).toEqual({
      title: "Once in a Lifetime",
      artists: ["Talking Heads"],
      album: "Remain in Light",
      secs: 259,
      isrc: "USWB19900001",
      location: null,
      uri: "spotify:track:xyz",
    });
  });

  test("TuneMyMusic CSV splits playlists and sends Favorite to Favorites", () => {
    const pls = parseExport("tunemymusic.csv", readFixture("tunemymusic.csv"));
    expect(pls).toHaveLength(2);
    expect(pls[0].name).toBe("Rock");
    expect(pls[0].liked).toBe(false);
    expect(pls[0].tracks[0]).toEqual({
      title: "Panama",
      artists: ["Van Halen"],
      album: "1984",
      secs: null,
      isrc: "USWB10400044",
      location: null,
      uri: "spotify:track:05RgAMGypEvqhNs5hPCbMS",
    });
    expect(pls[1].name).toBe("Favorites");
    expect(pls[1].liked).toBe(true);
    expect(pls[1].tracks[0].title).toBe("Declare Independence");
    expect(pls[1].tracks[0].artists).toEqual(["Björk"]);
  });

  test("Soundiiz CSV reads duration with trailing s and comma-joined artists", () => {
    const pls = parseExport("soundiiz.csv", readFixture("soundiiz.csv"));
    expect(pls).toHaveLength(1);
    expect(pls[0].tracks[0]).toEqual({
      title: "Unholy (feat. Kim Petras)",
      artists: ["Sam Smith", "Kim Petras"],
      album: "Unholy (feat. Kim Petras)",
      secs: 157,
      isrc: "GBUM72205415",
      location: null,
      uri: "https://open.spotify.com/track/3nqQXoyQOWXiESFLlDF1hG",
    });
  });

  test("Apple Music Library.xml skips Master and Smart playlists, collects Favorites, decodes entities", () => {
    const pls = parseExport("Library.xml", readFixture("Library.xml"));
    expect(pls).toHaveLength(2);
    expect(pls[0].name).toBe("Still Good");
    expect(pls[0].liked).toBe(false);
    expect(pls[0].tracks.map((t) => t.title)).toEqual(["Heaven & Hell", "Violence"]);
    expect(pls[0].tracks[0].location).toBe("file:///Users/me/Music/Heaven%20&%20Hell.mp3");
    expect(pls[0].tracks[0].secs).toBe(241);
    expect(pls[0].tracks[1].secs).toBe(170);
    expect(pls[1].name).toBe("Favorites");
    expect(pls[1].liked).toBe(true);
    expect(pls[1].tracks.map((t) => t.title)).toEqual(["Violence"]);
  });

  test("a quote in an Apple Music TXT title is only a character", () => {
    const txt = 'Name\tArtist\tAlbum\tTime\n"Heroes"\tDavid Bowie\tA\t1:00\n"Weird Al\tX\tB\t1:00\nLast\tY\tC\t1:00\n';
    expect(parseExport("list.txt", enc(txt))[0].tracks.map((t) => t.title)).toEqual(['"Heroes"', '"Weird Al', "Last"]);
  });

  test("Apple Music TXT UTF-8 and UTF-16LE with CR line endings parse identically", () => {
    const utf8 = parseExport("Music_playlist_utf8.txt", readFixture("Music_playlist_utf8.txt"));
    const utf16 = parseExport("Music_playlist_utf16le.txt", readFixture("Music_playlist_utf16le.txt"));
    expect(utf8).toHaveLength(1);
    expect(utf16).toHaveLength(1);
    expect(utf8[0].tracks).toEqual([
      {
        title: "Declare Independence",
        artists: ["Björk"],
        album: "Volta",
        secs: 252,
        isrc: null,
        location: "Macintosh HD/Users/me/Music/08 Declare Independence.m4p",
        uri: null,
      },
    ]);
    expect(utf16[0].tracks).toEqual(utf8[0].tracks);
  });

  test("M3U8 reads playlist name, EXTINF artist/title/duration, and locations", () => {
    const pls = parseExport("road.m3u8", readFixture("road.m3u8"));
    expect(pls).toHaveLength(1);
    expect(pls[0].name).toBe("Road");
    expect(pls[0].tracks).toEqual([
      {
        title: "Once in a Lifetime",
        artists: ["Talking Heads"],
        album: null,
        secs: 259,
        isrc: null,
        location: "Talking Heads/Remain in Light/04 Once in a Lifetime.flac",
        uri: null,
      },
      {
        title: "Heaven",
        artists: ["Me"],
        album: null,
        secs: 241,
        isrc: null,
        location: "C:\\Music\\Heaven.mp3",
        uri: null,
      },
    ]);
  });

  test("XSPF reads title, location, creator, album, duration, and Soundiiz isrc", () => {
    const pls = parseExport("road.xspf", readFixture("road.xspf"));
    expect(pls).toHaveLength(1);
    expect(pls[0].name).toBe("Road");
    expect(pls[0].tracks).toEqual([
      {
        title: "Once in a Lifetime",
        artists: ["Talking Heads"],
        album: "Remain in Light",
        secs: 259,
        isrc: null,
        location: "file:///music/Once%20in%20a%20Lifetime.flac",
        uri: null,
      },
    ]);

    const withIsrc =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<playlist version="1" xmlns="http://xspf.org/ns/0/"><trackList><track>' +
      "<title><![CDATA[Heaven & Hell]]></title><creator>Me</creator><isrc>US-123-45-67890</isrc>" +
      "</track></trackList></playlist>";
    const parsed = parseExport("mix.xspf", enc(withIsrc));
    expect(parsed[0].name).toBe("mix");
    expect(parsed[0].tracks[0].title).toBe("Heaven & Hell");
    expect(parsed[0].tracks[0].isrc).toBe("US1234567890");
  });

  test("Apple Music XML skips Folder, Distinguished Kind, and Visible=false; rejects truncated XML", () => {
    const xml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<plist version="1.0"><dict>' +
      "<key>Tracks</key><dict><key>1</key><dict>" +
      "<key>Track ID</key><integer>1</integer>" +
      "<key>Name</key><string>Rock &#38; Roll</string>" +
      "<key>Artist</key><string>Band</string>" +
      "</dict></dict>" +
      "<key>Playlists</key><array>" +
      "<dict><key>Name</key><string>Music</string><key>Distinguished Kind</key><integer>4</integer><key>Playlist Items</key><array><dict><key>Track ID</key><integer>1</integer></dict></array></dict>" +
      "<dict><key>Name</key><string>My Folder</string><key>Folder</key><true/><key>Playlist Items</key><array><dict><key>Track ID</key><integer>1</integer></dict></array></dict>" +
      "<dict><key>Name</key><string>Hidden</string><key>Visible</key><false/><key>Playlist Items</key><array><dict><key>Track ID</key><integer>1</integer></dict></array></dict>" +
      "<dict><key>Name</key><string>Keep Me</string><key>Playlist Items</key><array><dict><key>Track ID</key><integer>1</integer></dict></array></dict>" +
      "</array></dict></plist>";
    const pls = parseExport("Library.xml", enc(xml));
    expect(pls.map((p) => p.name)).toEqual(["Keep Me"]);
    expect(pls[0].tracks[0].title).toBe("Rock & Roll");

    expect(() => parseExport("broken.xml", enc(xml.slice(0, 120)))).toThrow(/incomplete|malformed/i);
  });

  test("windows-1252 fallback decodes non-UTF-8 exports", () => {
    // "Björk" in Windows-1252: 0xF6 = ö
    const prefix = enc("title,artist,album,duration\nDeclare Independence,Bj");
    const suffix = enc("rk,Volta,252s\n");
    const bytes = new Uint8Array(prefix.length + 1 + suffix.length);
    bytes.set(prefix, 0);
    bytes[prefix.length] = 0xf6;
    bytes.set(suffix, prefix.length + 1);
    const pls = parseExport("win1252.csv", bytes);
    expect(pls[0].tracks[0].artists).toEqual(["Björk"]);
  });

  test("detects format from content rather than file extension", () => {
    const pls = parseExport("wrong-extension.csv", readFixture("Playlist1.json"));
    expect(pls[0].name).toBe("Road");
    const xmlPls = parseExport("not-json.txt", readFixture("Library.xml"));
    expect(xmlPls[0].name).toBe("Still Good");
  });
});

describe("edge cases, encodings, and error handling", () => {
  test("quotes, commas, and newlines inside CSV cells", () => {
    const csv =
      'title,artist,album,isrc,platform,trackId,duration\r\n' +
      '"Line 1\nLine 2, ""quoted""","Artist, One","Album\r\nTwo",US123,spotify,id1,185s\r\n';
    const pls = parseExport("tricky.csv", enc(csv));
    expect(pls[0].tracks[0]).toEqual({
      title: 'Line 1\nLine 2, "quoted"',
      artists: ["Artist", "One"],
      album: "Album\r\nTwo",
      secs: 185,
      isrc: "US123",
      location: null,
      uri: "spotify:track:id1",
    });
  });

  test("CR-only text works for CSV and M3U as well as Apple TXT", () => {
    const m3u = "#EXTM3U\r#PLAYLIST:CR List\r#EXTINF:-1,Joni Mitchell - Blue\rBlue.flac\r";
    const pls = parseExport("cr.m3u", enc(m3u));
    expect(pls[0].name).toBe("CR List");
    expect(pls[0].tracks[0].title).toBe("Blue");
    expect(pls[0].tracks[0].secs).toBeNull();

    const csv = "title,artist,album,duration\rBlue,Joni Mitchell,Blue,180s\r";
    const csvPls = parseExport("cr.csv", enc(csv));
    expect(csvPls[0].tracks[0].title).toBe("Blue");
  });

  test("UTF-16LE without BOM and UTF-16BE with BOM", () => {
    const src = "Name\tArtist\tAlbum\tTime\rBlue\tJoni Mitchell\tBlue\t180";
    // UTF-16LE without BOM
    const le = new Uint8Array(src.length * 2);
    for (let i = 0; i < src.length; i++) {
      const code = src.charCodeAt(i);
      le[i * 2] = code & 0xff;
      le[i * 2 + 1] = code >> 8;
    }
    const lePls = parseExport("no_bom_le.txt", le);
    expect(lePls[0].tracks[0].title).toBe("Blue");

    // UTF-16BE with BOM
    const be = new Uint8Array(2 + src.length * 2);
    be[0] = 0xfe;
    be[1] = 0xff;
    for (let i = 0; i < src.length; i++) {
      const code = src.charCodeAt(i);
      be[2 + i * 2] = code >> 8;
      be[2 + i * 2 + 1] = code & 0xff;
    }
    const bePls = parseExport("bom_be.txt", be);
    expect(bePls[0].tracks[0].title).toBe("Blue");
  });

  test("UTF-8 BOM is stripped before format detection", () => {
    const json = readFixture("Playlist1.json");
    const withBom = new Uint8Array(3 + json.length);
    withBom.set([0xef, 0xbb, 0xbf], 0);
    withBom.set(json, 3);
    const pls = parseExport("bom.json", withBom);
    expect(pls[0].name).toBe("Road");
  });

  test("empty file throws an actionable error", () => {
    expect(() => parseExport("empty.csv", new Uint8Array())).toThrow(/empty/i);
    expect(() => parseExport("spaces.txt", enc("   \r\n\t "))).toThrow(/empty/i);
  });

  test("cut-off JSON throws an actionable error", () => {
    const raw = readFixture("Playlist1.json");
    const cut = raw.subarray(0, Math.floor(raw.length / 2));
    expect(() => parseExport("Playlist1.json", cut)).toThrow(/incomplete|damaged/i);
  });

  test("HTML file named .csv throws a clear error", () => {
    const html = "<!DOCTYPE html><html><head><title>Sign in</title></head><body>Login</body></html>";
    expect(() => parseExport("playlist.csv", enc(html))).toThrow(/HTML|web page/i);
  });

  test("zip archive and unknown files tell the user what to do next", () => {
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    expect(() => parseExport("my_spotify_data.zip", zipBytes)).toThrow(/unzip/i);
    expect(() => parseExport("notes.txt", enc("hello world, just a note"))).toThrow(/unsupported|recognize/i);
  });

  test("__proto__ as playlist name, track title, and artist stays safe", () => {
    const tmm =
      "Track name,Artist name,Album,Playlist name,Type,ISRC,Spotify - id\n" +
      "__proto__,__proto__,constructor,__proto__,Playlist,,abc\n";
    const pls = parseExport("proto.csv", enc(tmm));
    expect(pls).toHaveLength(1);
    expect(pls[0].name).toBe("__proto__");
    expect(pls[0].tracks[0].title).toBe("__proto__");

    const lib = [libTrack("__proto__", { artist: "__proto__", album: "constructor", secs: 200 })];
    const matched = matchTracks(pls[0].tracks, lib);
    expect(matched[0].path).toBe("/music/__proto__.flac");

    const merged = mergeImportedPlaylists(
      [{ id: "1", name: "__proto__", tracks: [] }],
      [{ name: "__proto__", paths: ["/music/__proto__.flac"], liked: false }],
      "favorites",
      () => "2",
    );
    expect(merged.playlists.map((p) => p.name)).toEqual(["__proto__", "__proto__ 2"]);
  });
});

describe("matching rules", () => {
  test("live against studio versions never match automatically", () => {
    const lib = [
      libTrack("Once in a Lifetime", { artist: "Talking Heads", album: "Remain in Light", secs: 259 }),
    ];
    const liveBracket = wantedTrack("Once in a Lifetime (Live)", { artists: ["Talking Heads"], secs: 259 });
    const liveDash = wantedTrack("Once in a Lifetime - Live in Rome", { artists: ["Talking Heads"], secs: 259 });
    const res = matchTracks([liveBracket, liveDash], lib);
    expect(res[0].path).toBeNull();
    expect(res[0].near).toBeUndefined();
    expect(res[1].path).toBeNull();
    expect(res[1].near).toBeUndefined();

    // And a studio wanted track must not match a live library file
    const liveLib = [libTrack("Once in a Lifetime (Live)", { artist: "Talking Heads", secs: 259 })];
    const studioWanted = wantedTrack("Once in a Lifetime", { artists: ["Talking Heads"], secs: 259 });
    expect(matchTracks([studioWanted], liveLib)[0].path).toBeNull();
  });

  test("remaster suffix matches studio tracks, while version markers still distinguish versions", () => {
    const lib = [
      libTrack("Once in a Lifetime", { artist: "Talking Heads", album: "Remain in Light", secs: 259 }),
      libTrack("Blue", { artist: "Joni Mitchell", album: "Blue", secs: 180 }),
    ];
    const res = matchTracks(
      [
        wantedTrack("Once in a Lifetime - 2005 Remaster", { artists: ["Talking Heads"], secs: 259 }),
        wantedTrack("Blue (Remastered 2009)", { artists: ["Joni Mitchell"], secs: 181 }),
      ],
      lib,
    );
    expect(res[0].path).toBe("/music/Once in a Lifetime.flac");
    expect(res[1].path).toBe("/music/Blue.flac");

    expect(versionKey("Live and Let Die")).toBe("");
    expect(versionKey("Once in a Lifetime (Live)")).toBe("live");
    expect(versionKey("Song (Club Remix)")).toBe("remix");
    expect(versionKey("Song - Sped Up")).toBe("sped up");
    expect(norm("!!!")).toBe("!!!");

    const featLib = [
      libTrack("Unholy", { artist: "Sam Smith", album_artist: "Sam Smith & Kim Petras", secs: 157 }),
      libTrack("Bridge & Tunnel", { artist: "Simon and Garfunkel", secs: 200 }),
    ];
    const featRes = matchTracks(
      [
        wantedTrack("Unholy (feat. Kim Petras)", { artists: ["Sam Smith", "Kim Petras"], secs: 157 }),
        wantedTrack("Bridge and Tunnel", { artists: ["Simon & Garfunkel"], secs: 200 }),
      ],
      featLib,
    );
    expect(featRes.map((r) => r.path)).toEqual(["/music/Unholy.flac", "/music/Bridge & Tunnel.flac"]);
  });

  test("duplicates keep their exact order", () => {
    const lib = [
      libTrack("Blue", { artist: "Joni Mitchell", secs: 180 }),
      libTrack("Heaven", { artist: "Talking Heads", secs: 241 }),
    ];
    const wanted = [
      wantedTrack("Blue", { artists: ["Joni Mitchell"], secs: 180 }),
      wantedTrack("Heaven", { artists: ["Talking Heads"], secs: 241 }),
      wantedTrack("Blue", { artists: ["Joni Mitchell"], secs: 180 }),
      wantedTrack("Not Here", { artists: ["Nobody"], secs: 100 }),
      wantedTrack("Heaven", { artists: ["Talking Heads"], secs: 241 }),
    ];
    const res = matchTracks(wanted, lib);
    expect(res.map((r) => r.path)).toEqual([
      "/music/Blue.flac",
      "/music/Heaven.flac",
      "/music/Blue.flac",
      null,
      "/music/Heaven.flac",
    ]);
  });

  test("non-Latin titles match cleanly without collapsing to empty", () => {
    const lib = [
      libTrack("夜明けのシルエット", { artist: "Rina Takahashi", secs: 215 }),
      libTrack("Свет далёких окон", { artist: "Ilya Morozov", secs: 190 }),
      libTrack("ضوء القمر على البحر", { artist: "Nadia Benali", secs: 230 }),
      libTrack("새벽의 고속도로", { artist: "Yuki Sato", secs: 205 }),
      libTrack("Declare Independence", { artist: "Bjork", secs: 252 }),
    ];
    const res = matchTracks(
      [
        wantedTrack("夜明けのシルエット", { artists: ["Rina Takahashi"], secs: 215 }),
        wantedTrack("Свет далеких окон", { artists: ["Ilya Morozov"], secs: 190 }),
        wantedTrack("ضوء القمر على البحر", { artists: ["Nadia Benali"], secs: 231 }),
        wantedTrack("새벽의 고속도로", { artists: ["Yuki Sato"], secs: 205 }),
        wantedTrack("Declare Independence", { artists: ["Björk"], secs: 252 }),
      ],
      lib,
    );
    expect(res.map((r) => r.path)).toEqual(lib.map((t) => t.path));
  });

  test("same title with two lengths picks the matching length and rejects distant ones", () => {
    const lib = [
      libTrack("Echoes", { path: "/music/echoes-short.flac", artist: "Pink Floyd", secs: 240 }),
      libTrack("Echoes", { path: "/music/echoes-long.flac", artist: "Pink Floyd", secs: 1410 }),
    ];
    const res = matchTracks(
      [
        wantedTrack("Echoes", { artists: ["Pink Floyd"], secs: 242 }),
        wantedTrack("Echoes", { artists: ["Pink Floyd"], secs: 1408 }),
        wantedTrack("Echoes", { artists: ["Pink Floyd"], secs: 500 }),
      ],
      lib,
    );
    expect(res.map((r) => r.path)).toEqual(["/music/echoes-short.flac", "/music/echoes-long.flac", null]);
  });

  test("an artist name inside a longer one is a different artist", () => {
    const lib = [
      libTrack("Hello", { path: "/as.flac", artist: "Air Supply", secs: 200 }),
      libTrack("Duet", { path: "/duet.flac", artist: "Sam Smith & Kim Petras", secs: 200 }),
    ];
    const got = matchTracks(
      [
        wantedTrack("Hello", { artists: ["Air"], secs: 200 }),
        wantedTrack("Duet", { artists: ["Kim Petras"], secs: 200 }),
      ],
      lib,
    );
    expect(got.map((r) => r.path)).toEqual([null, "/duet.flac"]);
  });

  test("a matching folder and file name needs the title or the artist to agree", () => {
    const lib = [libTrack("Correct Song", { path: "/music/Alpha/Hits/01 Intro.flac", artist: "Alpha" })];
    const want = (title: string, artist: string) =>
      matchTracks([wantedTrack(title, { artists: [artist], location: "file:///Other/Alpha/Hits/01%20Intro.flac" })], lib)[0].path;
    expect(want("Totally Different", "Beta")).toBeNull();
    expect(want("Old Title", "Alpha")).toBe(lib[0].path);
  });

  test("a CSV with an open quote is refused instead of losing songs", () => {
    const csv = 'title,artist,album,isrc\n"Hello,World,A,\nSecond,Song,B,\n';
    expect(() => parseExport("x.csv", enc(csv))).toThrow(/damaged/);
  });

  test("a shared file name alone never matches another artist's song", () => {
    const lib = [libTrack("Intro", { path: "/music/Beta/Greatest Hits/01 Intro.m4a", artist: "Beta", secs: 60 })];
    const want = (artists: string[]) =>
      matchTracks([wantedTrack("Intro", { artists, secs: 61, location: "file:///Users/me/Music/Alpha/Greatest%20Hits/01%20Intro.m4a" })], lib)[0].path;
    expect(want(["Alpha"])).toBeNull();
    expect(want(["Beta"])).toBe(lib[0].path);
    // an M3U line without tags has only the file name to go by
    expect(want([])).toBe(lib[0].path);
  });

  test("path exact match, unique path tail, and ambiguous tail fallback", () => {
    const lib = [
      libTrack("Heaven & Hell", { path: "/Users/me/Music/Heaven & Hell.mp3", artist: "Me", secs: 241 }),
      libTrack("Intro A", { path: "/music/Album A/01 Intro.flac", artist: "Band A", secs: 60 }),
      libTrack("Intro B", { path: "/music/Album B/01 Intro.flac", artist: "Band B", secs: 60 }),
    ];
    const res = matchTracks(
      [
        wantedTrack("Other Title", { location: "file:///Users/me/Music/Heaven%20&%20Hell.mp3" }),
        wantedTrack("Other Title", { location: "C:\\Different\\Album A\\01 Intro.flac" }),
        wantedTrack("Other Title", { location: "01 Intro.flac" }),
      ],
      lib,
    );
    expect(res[0].path).toBe("/Users/me/Music/Heaven & Hell.mp3");
    expect(res[1].path).toBe("/music/Album A/01 Intro.flac");
    // ambiguous basename alone must not guess
    expect(res[2].path).toBeNull();
  });

  test("ISRC matches across formatting and breaks ties by album; different ISRC falls through", () => {
    const lib = [
      libTrack("Panama", { path: "/music/hits.flac", artist: "Van Halen", album: "Best Of", isrc: "us-wb1-04-00044", secs: 212 }),
      libTrack("Panama", { path: "/music/1984.flac", artist: "Van Halen", album: "1984", isrc: "USWB10400044", secs: 212 }),
      libTrack("Blue", { path: "/music/blue.flac", artist: "Joni Mitchell", isrc: "OTHERISRC001", secs: 180 }),
    ];
    const res = matchTracks(
      [
        wantedTrack("Different Spelling", { artists: ["Van Halen"], album: "1984", isrc: "USWB10400044", secs: 210 }),
        wantedTrack("Blue", { artists: ["Joni Mitchell"], isrc: "DIFFISRC9999", secs: 180 }),
      ],
      lib,
    );
    expect(res[0].path).toBe("/music/1984.flac");
    expect(res[1].path).toBe("/music/blue.flac");
  });

  test("near match requires same artist, >= 0.9 title similarity, length within 3 s, and never auto-matches", () => {
    const lib = [
      libTrack("Once in a Lifetime", { artist: "Talking Heads", secs: 259 }),
    ];
    const res = matchTracks(
      [
        // 1 typo in 18 chars -> similarity 17/18 = 0.944, length diff 2s
        wantedTrack("Once in a Lifetme", { artists: ["Talking Heads"], secs: 261 }),
        // same typo, but length diff 5s (> 3s) -> no near match
        wantedTrack("Once in a Lifetme", { artists: ["Talking Heads"], secs: 264 }),
      ],
      lib,
    );
    expect(res[0].path).toBeNull();
    expect(res[0].near).toBe("/music/Once in a Lifetime.flac");
    expect(res[1].path).toBeNull();
    expect(res[1].near).toBeUndefined();
  });

  test("mergeImportedPlaylists joins Favorites without duplicates and numbers colliding names", () => {
    const existing = [
      { id: "favorites", name: "Favorites", tracks: ["/a.flac", "/b.flac"] },
      { id: "p1", name: "Road", tracks: ["/a.flac"] },
      { id: "p2", name: "Road 2", tracks: ["/b.flac"] },
    ];
    let seq = 0;
    const { playlists, firstId, changed } = mergeImportedPlaylists(
      existing,
      [
        { name: "Liked Songs", paths: ["/b.flac", "/c.flac", "/c.flac"], liked: true },
        { name: "Road", paths: ["/a.flac", "/a.flac"], liked: false },
        { name: "Road", paths: ["/d.flac"], liked: false },
      ],
      "favorites",
      () => `new-${++seq}`,
    );
    expect(changed).toBe(true);
    expect(firstId).toBe("favorites");
    expect(playlists.find((p) => p.id === "favorites")?.tracks).toEqual(["/a.flac", "/b.flac", "/c.flac"]);
    const created = playlists.slice(3);
    expect(created.map((p) => p.name)).toEqual(["Road 3", "Road 4"]);
    // normal playlists keep duplicates
    expect(created[0].tracks).toEqual(["/a.flac", "/a.flac"]);
  });
});

describe("performance", () => {
  test("50,000 library tracks x 5,000 wanted matches in under 1 second", () => {
    const lib: Track[] = new Array(50_000);
    for (let i = 0; i < 50_000; i++) {
      const artistIdx = i % 1000;
      lib[i] = {
        path: `/music/artist-${artistIdx}/album-${i % 200}/track-${i}.flac`,
        title: `Track Title Number ${i}`,
        artist: `Artist ${artistIdx}`,
        album_artist: `Artist ${artistIdx}`,
        album: `Album ${i % 200}`,
        track_no: (i % 15) + 1,
        disc: 1,
        year: 2000 + (i % 25),
        isrc: i % 3 === 0 ? `USPL${String(i).padStart(8, "0")}` : null,
        genre: "Rock",
        secs: 180 + (i % 180),
        added: 1700000000,
      };
    }

    const wanted: ImportedTrack[] = new Array(5_000);
    for (let i = 0; i < 5_000; i++) {
      if (i % 5 === 0) {
        // exact ISRC hit
        const idx = i * 3;
        wanted[i] = wantedTrack(`Track Title Number ${idx}`, {
          artists: [`Artist ${idx % 1000}`],
          isrc: `USPL${String(idx).padStart(8, "0")}`,
          secs: 180 + (idx % 180),
        });
      } else if (i % 5 === 1) {
        // near match (1 char typo)
        const idx = i * 7;
        wanted[i] = wantedTrack(`Track Tytle Number ${idx}`, {
          artists: [`Artist ${idx % 1000}`],
          secs: 180 + (idx % 180),
        });
      } else if (i % 5 === 2) {
        // unmatched
        wanted[i] = wantedTrack(`Completely Missing Song ${i}`, {
          artists: [`Artist ${i % 1000}`],
          secs: 210,
        });
      } else {
        // exact title + artist hit (with remaster suffix)
        const idx = i * 9;
        wanted[i] = wantedTrack(`Track Title Number ${idx} - 2011 Remaster`, {
          artists: [`Artist ${idx % 1000}`],
          secs: 180 + (idx % 180),
        });
      }
    }

    const t0 = performance.now();
    const res = matchTracks(wanted, lib);
    const ms = performance.now() - t0;

    expect(res).toHaveLength(5_000);
    expect(res[0].path).toBe(lib[0].path);
    expect(res[1].path).toBeNull();
    expect(res[1].near).toBe(lib[7].path);
    expect(res[2].path).toBeNull();
    expect(res[3].path).toBe(lib[27].path);
    expect(ms).toBeLessThan(process.env.CI ? Infinity : 1000);
    console.log(`[perf] matchTracks 50,000 x 5,000: ${ms.toFixed(1)} ms`);
  });

  test("10 MB Apple Music Library.xml parses quickly", () => {
    // Generate ~10 MB of realistic Apple Music Library XML
    const chunks: string[] = [
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
        '<plist version="1.0">\n<dict>\n\t<key>Major Version</key><integer>1</integer>\n\t<key>Tracks</key>\n\t<dict>\n',
    ];
    let size = chunks[0].length;
    let id = 1;
    const targetBytes = 10 * 1024 * 1024;
    while (size < targetBytes) {
      const entry =
        `\t\t<key>${id}</key>\n\t\t<dict>\n` +
        `\t\t\t<key>Track ID</key><integer>${id}</integer>\n` +
        `\t\t\t<key>Name</key><string>Song Number ${id} &amp; More</string>\n` +
        `\t\t\t<key>Artist</key><string>Artist ${id % 1000}</string>\n` +
        `\t\t\t<key>Album Artist</key><string>Artist ${id % 1000}</string>\n` +
        `\t\t\t<key>Album</key><string>Album ${id % 500}</string>\n` +
        `\t\t\t<key>Kind</key><string>MPEG audio file</string>\n` +
        `\t\t\t<key>Size</key><integer>8421000</integer>\n` +
        `\t\t\t<key>Total Time</key><integer>215000</integer>\n` +
        `\t\t\t<key>Disc Number</key><integer>1</integer>\n` +
        `\t\t\t<key>Track Number</key><integer>${(id % 12) + 1}</integer>\n` +
        `\t\t\t<key>Year</key><integer>2022</integer>\n` +
        `\t\t\t<key>Date Modified</key><date>2025-01-01T00:00:00Z</date>\n` +
        `\t\t\t<key>Date Added</key><date>2025-01-01T00:00:00Z</date>\n` +
        `\t\t\t<key>Bit Rate</key><integer>320</integer>\n` +
        `\t\t\t<key>Sample Rate</key><integer>44100</integer>\n` +
        `\t\t\t<key>Play Count</key><integer>12</integer>\n` +
        `\t\t\t<key>Persistent ID</key><string>${id.toString(16).padStart(16, "0")}</string>\n` +
        `\t\t\t<key>Track Type</key><string>File</string>\n` +
        `\t\t\t<key>Location</key><string>file:///Users/me/Music/Artist%20${id % 1000}/Song%20${id}.mp3</string>\n` +
        `\t\t</dict>\n`;
      chunks.push(entry);
      size += entry.length;
      id++;
    }
    const trackCount = id - 1;
    chunks.push("\t</dict>\n\t<key>Playlists</key>\n\t<array>\n");
    chunks.push(
      "\t\t<dict>\n\t\t\t<key>Name</key><string>Big Mix</string>\n\t\t\t<key>Playlist Items</key>\n\t\t\t<array>\n",
    );
    for (let i = 1; i <= 2000; i++) {
      chunks.push(`\t\t\t\t<dict><key>Track ID</key><integer>${i}</integer></dict>\n`);
    }
    chunks.push("\t\t\t</array>\n\t\t</dict>\n\t</array>\n</dict>\n</plist>\n");

    const bytes = new TextEncoder().encode(chunks.join(""));
    const mb = bytes.byteLength / (1024 * 1024);

    const t0 = performance.now();
    const pls = parseExport("Library.xml", bytes);
    const ms = performance.now() - t0;

    expect(mb).toBeGreaterThanOrEqual(10);
    expect(pls).toHaveLength(1);
    expect(pls[0].name).toBe("Big Mix");
    expect(pls[0].tracks).toHaveLength(2000);
    expect(pls[0].tracks[0].title).toBe("Song Number 1 & More");
    expect(ms).toBeLessThan(process.env.CI ? Infinity : 2000);
    console.log(`[perf] parseExport ${mb.toFixed(1)} MB Library.xml (${trackCount} tracks): ${ms.toFixed(1)} ms`);
  });
});

describe("M3U files", () => {
  const track = (path: string, title: string, artist: string | null = null) =>
    ({ path, title, artist, album_artist: null, album: null, track_no: null, disc: null, year: null, isrc: null, genre: null, secs: 0, added: 0 });
  const paths = (m3u: string, lib: ReturnType<typeof track>[], name = "x.m3u8") =>
    matchTracks(parseExport(name, new TextEncoder().encode(m3u))[0].tracks, lib).map((r) => r.path);

  test("what Plinth writes reads back (the Rust writer's test pins the same file)", () => {
    const lib = [
      track("/music/A/1.flac", "One", "Ann"),
      track("/music/Playlists/#2.mp3", "Two"),
      track("/music/Playlists/sub/3.mp3", "Drei é", "Bo"),
    ];
    const [pl] = parseExport("export.m3u8", readFixture("export.m3u8"));
    expect(pl.tracks.map((t) => t.secs)).toEqual([201, null, 65]);
    expect(matchTracks(pl.tracks, lib).map((r) => r.path)).toEqual(lib.map((t) => t.path));
  });

  test("Latin-1, CRLF, a BOM, backslashes and file URLs", () => {
    const lib = [track("/m/Björk/Jóga.mp3", "Jóga", "Björk"), track("/m/x y/2.mp3", "Two")];
    const latin1 = Uint8Array.from("#EXTM3U\r\n#EXTINF:5,Bj\xf6rk - J\xf3ga\r\n..\\Bj\xf6rk\\J\xf3ga.mp3\r\n", (c) => c.charCodeAt(0));
    expect(matchTracks(parseExport("a.m3u", latin1)[0].tracks, lib)[0].path).toBe(lib[0].path);
    expect(paths("\uFEFFfile:///m/x%20y/2.mp3\n", lib)).toEqual([lib[1].path]);
  });

  test("bare relative names find the folder the entries agree on", () => {
    const lib = ["a", "b"].flatMap((d) => [1, 2, 3].map((n) => track(`/m/${d}/0${n}.mp3`, `${d}${n}`)));
    // 04 is only in a, which says nothing about where the file is; 01 and 02 are in both
    lib.push(track("/m/b/04.mp3", "b4"));
    expect(paths("01.mp3\n02.mp3\n04.mp3\n", lib)).toEqual(["/m/b/01.mp3", "/m/b/02.mp3", "/m/b/04.mp3"]);
    // one bare name that two folders hold is not guessed
    expect(paths("01.mp3\n", lib)).toEqual([null]);
  });

  test("streams are counted and left out", () => {
    const [pl] = parseExport("r.m3u", new TextEncoder().encode("#EXTINF:-1,Radio\nhttp://x/live\nHTTPS://y/a.mp3\nrtsp://z\nC:\\m\\a.mp3\n"));
    expect(pl.streams).toBe(3);
    expect(pl.tracks.map((t) => t.location)).toEqual(["C:\\m\\a.mp3"]);
  });

  test("bad input: too big, too many lines, endless lines, binary, paths outside the library", () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    expect(() => parseExport("a.m3u", new Uint8Array(M3U_MAX_BYTES + 1))).toThrow(/too large/);
    expect(() => parseExport("a.m3u", enc("a.mp3\n".repeat(100_001)))).toThrow(/lines/);
    expect(parseExport("a.m3u", enc(`${"a".repeat(5000)}.mp3\nb\0.mp3\n`))[0].tracks).toEqual([]);
    // a match is always a library path, never the one the file names
    expect(paths("/etc/passwd\n../../secret.mp3\n", [track("/m/a.mp3", "A")])).toEqual([null, null]);
  });
});
