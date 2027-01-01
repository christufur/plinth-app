// TTML lyric sheets (Apple-style) parsed as data. bun has no DOMParser, so a small tokenizer
// builds a tree; the walk only ever reads text. Bad input yields no lines.

import type { Line, Syllable, Word } from "./lrc";

export type XmlNode = {
  tag: string;
  attrs: Record<string, string>;
  children: Array<XmlNode | string>;
};

const MAX = 1_000_000;
// the same cap as LRC: a hostile sheet must not fill the DOM
const MAX_LINES = 2000;

const local = (name: string) => {
  const i = name.indexOf(":");
  return (i >= 0 ? name.slice(i + 1) : name).toLowerCase();
};

const attr = (node: XmlNode, key: string): string | undefined => {
  const want = key.toLowerCase();
  for (const [k, v] of Object.entries(node.attrs)) {
    if (k.toLowerCase() === want || local(k) === want) return v;
  }
  return undefined;
};

function decode(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (all, body: string) => {
    if (body[0] === "#") {
      const n = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      // past the last code point it throws, which would lose the whole sheet
      return n <= 0x10ffff ? String.fromCodePoint(n) : all;
    }
    switch (body) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default:
        return all;
    }
  });
}

/** Clock times: h:mm:ss.mmm, mm:ss.mmm, or 12.3s. */
export function parseClock(raw: string): number | null {
  const s = raw.trim();
  const sec = /^(\d+(?:\.\d+)?)s$/i.exec(s);
  if (sec) return Number(sec[1]);
  const hms = /^(\d+):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(s);
  if (hms) {
    const frac = hms[4] ? Number(hms[4].padEnd(3, "0")) / 1000 : 0;
    return Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]) + frac;
  }
  const ms = /^(\d+):(\d{2})(?:\.(\d{1,3}))?$/.exec(s);
  if (ms) {
    const frac = ms[3] ? Number(ms[3].padEnd(3, "0")) / 1000 : 0;
    return Number(ms[1]) * 60 + Number(ms[2]) + frac;
  }
  return null;
}

function parseAttrs(src: string): Record<string, string> | null {
  const attrs: Record<string, string> = {};
  const re = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  let last = 0;
  const trimmed = src.trim();
  if (!trimmed) return attrs;
  while ((m = re.exec(src))) {
    if (src.slice(last, m.index).trim()) return null;
    attrs[m[1]] = decode(m[2] ?? m[3] ?? "");
    last = m.index + m[0].length;
  }
  if (src.slice(last).replace(/\/\s*$/, "").trim()) return null;
  return attrs;
}

/** Tokenize untrusted TTML/XML into a tree. Returns null on anything that is not well-formed enough. */
export function parseXml(src: string): XmlNode | null {
  if (!src || src.length > MAX) return null;
  const root: XmlNode = { tag: "#root", attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  let i = 0;
  const n = src.length;
  try {
    while (i < n) {
      if (src[i] !== "<") {
        const next = src.indexOf("<", i);
        const text = decode(src.slice(i, next < 0 ? n : next));
        if (text) stack[stack.length - 1].children.push(text);
        i = next < 0 ? n : next;
        continue;
      }
      if (src.startsWith("<!--", i)) {
        const end = src.indexOf("-->", i + 4);
        if (end < 0) return null;
        i = end + 3;
        continue;
      }
      if (src.startsWith("<![CDATA[", i)) {
        const end = src.indexOf("]]>", i + 9);
        if (end < 0) return null;
        stack[stack.length - 1].children.push(src.slice(i + 9, end));
        i = end + 3;
        continue;
      }
      if (src.startsWith("<?", i) || src.startsWith("<!", i)) {
        const end = src.indexOf(">", i + 2);
        if (end < 0) return null;
        i = end + 1;
        continue;
      }
      const close = src[i + 1] === "/";
      const gt = src.indexOf(">", i + 1);
      // the attribute pattern is quadratic, and no real tag is this long
      if (gt < 0 || gt - i > 4096) return null;
      const inner = src.slice(i + (close ? 2 : 1), gt).trim();
      if (close) {
        const name = inner.split(/\s/)[0] ?? "";
        const node = stack.pop();
        if (!node || node.tag === "#root" || local(node.tag) !== local(name)) return null;
        i = gt + 1;
        continue;
      }
      const self = inner.endsWith("/");
      const body = self ? inner.slice(0, -1).trim() : inner;
      const sp = body.search(/\s/);
      const tag = (sp < 0 ? body : body.slice(0, sp)).trim();
      if (!tag) return null;
      const attrs = parseAttrs(sp < 0 ? "" : body.slice(sp));
      if (!attrs) return null;
      const node: XmlNode = { tag, attrs, children: [] };
      stack[stack.length - 1].children.push(node);
      if (!self) stack.push(node);
      i = gt + 1;
    }
    if (stack.length !== 1) return null;
    const tops = root.children.filter((c): c is XmlNode => typeof c !== "string");
    return tops.length === 1 ? tops[0] : root;
  } catch {
    return null;
  }
}

function textOf(node: XmlNode | string): string {
  if (typeof node === "string") return node;
  if (local(node.tag) === "br") return " ";
  return node.children.map(textOf).join("");
}

function isBg(node: XmlNode): boolean {
  const role = attr(node, "role") ?? "";
  return role.split(/\s+/).includes("x-bg");
}

type Piece = { time: number; end: number; text: string };

function hasTimedChild(node: XmlNode, bg: boolean): boolean {
  return node.children.some(
    (c) =>
      typeof c !== "string" &&
      !(isBg(c) !== bg && local(c.tag) === "span") &&
      (!!attr(c, "begin") || local(c.tag) === "span"),
  );
}

function collectPieces(
  node: XmlNode,
  inheritedBegin: number | null,
  inheritedEnd: number | null,
  out: Piece[],
  bg: boolean,
) {
  const begin = parseClock(attr(node, "begin") ?? "") ?? inheritedBegin;
  const end = parseClock(attr(node, "end") ?? "") ?? inheritedEnd;
  const kids = node.children;
  if (!hasTimedChild(node, bg)) {
    const text = textOf(node);
    if (text && begin != null) out.push({ time: begin, end: end ?? begin, text });
    return;
  }
  for (const child of kids) {
    if (typeof child === "string") {
      if (child && begin != null && !/^\s+$/.test(child)) out.push({ time: begin, end: end ?? begin, text: child });
      else if (/^\s+$/.test(child)) out.push({ time: begin ?? 0, end: end ?? begin ?? 0, text: child });
      continue;
    }
    if (isBg(child) !== bg && local(child.tag) === "span") continue;
    collectPieces(child, begin, end, out, bg);
  }
}

/** Syllables with no white space between them join into one seamless word, keeping syllable timings in `parts`. */
export function joinWords(pieces: Piece[]): Word[] {
  const words: Word[] = [];
  let cur: { time: number; end: number; text: string; parts: Syllable[] } | null = null;
  const flush = () => {
    if (!cur) return;
    const w: Word = { time: cur.time, end: cur.end, text: cur.text };
    if (cur.parts.length > 1) w.parts = cur.parts;
    words.push(w);
    cur = null;
  };
  for (const p of pieces) {
    if (/^\s+$/.test(p.text) || p.text === "") {
      flush();
      continue;
    }
    const lead = /^\s/.test(p.text);
    const trail = /\s$/.test(p.text);
    const core = p.text.replace(/\s+/g, " ").trim();
    if (!core) continue;
    if (lead) flush();
    const part: Syllable = { time: p.time, end: p.end, text: core };
    if (!cur) {
      cur = { time: p.time, end: p.end, text: core, parts: [part] };
    } else {
      cur.text += core;
      cur.end = Math.max(cur.end, p.end);
      cur.parts.push(part);
    }
    if (trail) flush();
  }
  flush();
  return words;
}

function agentMap(root: XmlNode): Map<string, "first" | "second"> {
  const ids: string[] = [];
  const walk = (n: XmlNode) => {
    // a group sings together, so it is not the other half of a duet
    if (local(n.tag) === "agent" && attr(n, "type") !== "group") {
      const id = attr(n, "id");
      if (id && !ids.includes(id)) ids.push(id);
    }
    for (const c of n.children) if (typeof c !== "string") walk(c);
  };
  walk(root);
  const map = new Map<string, "first" | "second">();
  if (ids[0]) map.set(ids[0], "first");
  if (ids[1]) map.set(ids[1], "second");
  return map;
}

function singerOf(id: string | undefined, agents: Map<string, "first" | "second">, seen: string[]): "first" | "second" | undefined {
  if (!id) return undefined;
  const known = agents.get(id);
  if (known) return known;
  if (agents.size) return "first";
  if (!seen.includes(id)) seen.push(id);
  return seen[0] === id ? "first" : seen[1] === id ? "second" : "first";
}

function findAll(node: XmlNode, tag: string, out: XmlNode[]) {
  if (local(node.tag) === tag) out.push(node);
  for (const c of node.children) if (typeof c !== "string") findAll(c, tag, out);
}

function lineFrom(p: XmlNode, agents: Map<string, "first" | "second">, seen: string[], background: boolean): Line | null {
  const time = parseClock(attr(p, "begin") ?? "");
  if (time == null) return null;
  const end = parseClock(attr(p, "end") ?? "") ?? undefined;
  // Only populate word timings when the line actually carries timed child spans; never invent them.
  const timedWords = hasTimedChild(p, background);
  const words = timedWords
    ? (() => {
        const pieces: Piece[] = [];
        collectPieces(p, time, end ?? null, pieces, background);
        return joinWords(pieces);
      })()
    : [];
  const text = (words.length ? words.map((w) => w.text).join(" ") : textOf(p)).replace(/\s+/g, " ").trim();
  if (!text) return null;
  const line: Line = { time, text };
  if (end != null) line.end = end;
  else if (words.length) line.end = words[words.length - 1].end;
  if (words.length) line.words = words;
  const agent = singerOf(attr(p, "agent"), agents, seen);
  if (agent) line.agent = agent;
  if (background) line.background = true;
  return line;
}

/** Walk a TTML tree into lyric lines. */
export function linesFromTtmlTree(root: XmlNode): Line[] {
  const agents = agentMap(root);
  const seen: string[] = [];
  const ps: XmlNode[] = [];
  findAll(root, "p", ps);
  const lines: Line[] = [];
  for (const p of ps) {
    if (lines.length >= MAX_LINES) break;
    const bgKids = p.children.filter((c): c is XmlNode => typeof c !== "string" && isBg(c));
    const main = lineFrom(
      bgKids.length
        ? { ...p, children: p.children.filter((c) => typeof c === "string" || !isBg(c)) }
        : p,
      agents,
      seen,
      false,
    );
    if (main) lines.push(main);
    for (const bg of bgKids) {
      const begin = parseClock(attr(bg, "begin") ?? "") ?? parseClock(attr(p, "begin") ?? "");
      if (begin == null) continue;
      const fake: XmlNode = {
        tag: "p",
        attrs: {
          begin: attr(bg, "begin") ?? attr(p, "begin") ?? "",
          end: attr(bg, "end") ?? attr(p, "end") ?? "",
          ...(attr(p, "agent") ? { agent: attr(p, "agent")! } : {}),
        },
        children: bg.children,
      };
      const line = lineFrom(fake, agents, seen, true);
      if (line) lines.push(line);
    }
  }
  // only two singers who both have lines make a duet
  const sung = (who: Line["agent"]) => lines.some((l) => l.agent === who && !l.background);
  if (!sung("first") || !sung("second")) for (const l of lines) delete l.agent;
  return lines.sort((a, b) => a.time - b.time || Number(!!a.background) - Number(!!b.background)).slice(0, MAX_LINES);
}

export function parseTtml(text: string): Line[] {
  try {
    const tree = parseXml(text);
    if (!tree) return [];
    return linesFromTtmlTree(tree);
  } catch {
    return [];
  }
}
