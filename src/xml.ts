import { XMLParser } from 'fast-xml-parser';

/** XML-escape text for element content. */
export function esc(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/**
 * One field value as element content, the way the Catalog API guide asks (Part B 1.4): characters XML does not allow are
 * dropped, every non-ASCII character becomes numeric entity TEXT ("é" -> "&#233;", sent as "&amp;#233;"; emoji too),
 * then the value goes in CDATA when it contains "<" (HTML; "]]>" split) or is XML-escaped otherwise. Result is pure ASCII.
 * Same formula as the maintainer's PHP library (Client::catalogValueXml()).
 */
export function valueXml(s: string): string {
  let v = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0) as number;
    const legal = cp === 0x09 || cp === 0x0a || cp === 0x0d || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || cp >= 0x10000;
    if (legal) v += ch;   // lone surrogates (0xD800-0xDFFF) fall out here too
  }
  v = asciiEntities(v);
  if (v.includes('<')) return '<![CDATA[' + v.replace(/\]\]>/g, ']]]]><![CDATA[>') + ']]>';
  return esc(v);
}

/** Every non-ASCII character as a numeric entity (text). Lone surrogates are dropped. */
export function asciiEntities(s: string): string {
  let out = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0) as number;
    if (cp < 0x80) out += ch;
    else if (cp >= 0xd800 && cp <= 0xdfff) continue;
    else out += '&#' + cp + ';';
  }
  return out;
}

const parser = new XMLParser({
  ignoreAttributes: true,
  removeNSPrefix: true,
  parseTagValue: false,   // keep "12.00" as text
  trimValues: false,      // keep HTML whitespace; we trim where a value is a code or number
  htmlEntities: true,     // decode numeric character references in one pass (tested: "&amp;#233;" stays "&#233;")
  processEntities: true,
  isArray: () => true,
  // replies can carry 80 KB HTML captions; the default entity expansion limits are for DTD entities only
});

export type XNode = { [k: string]: XVal[] };

/** Drops whitespace-only text between child elements (pretty-printed replies); real text of a leaf is kept as is. */
function dropMixedText(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(dropMixedText);
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) if (k !== '#text') o[k] = dropMixedText(x);
    return o;
  }
  return v;
}
export type XVal = string | XNode;

/** Parses a reply; returns the root element's content, or null when the body is not XML. */
export function parseReply(body: string): XNode | null {
  if (!body || !body.trim().startsWith('<')) return null;
  let doc: Record<string, unknown>;
  try {
    doc = dropMixedText(parser.parse(body, true)) as Record<string, unknown>;
  } catch {
    return null;
  }
  for (const [k, v] of Object.entries(doc)) {
    if (k.startsWith('?')) continue;
    const first = Array.isArray(v) ? v[0] : v;
    return first && typeof first === 'object' ? (first as XNode) : {};
  }
  return null;
}

/** All descendant elements named `name` (depth-first, namespace prefixes already removed). */
export function findAll(node: XVal | undefined, name: string, out: XVal[] = []): XVal[] {
  if (!node || typeof node === 'string') return out;
  for (const [k, vals] of Object.entries(node)) {
    for (const v of vals) {
      if (k === name) out.push(v);
      findAll(v, name, out);
    }
  }
  return out;
}

export function child(node: XVal | undefined, name: string): XVal | undefined {
  if (!node || typeof node === 'string') return undefined;
  return node[name]?.[0];
}

export function children(node: XVal | undefined, name: string): XVal[] {
  if (!node || typeof node === 'string') return [];
  return node[name] ?? [];
}

/** Text of a leaf element ('' for an empty one or one with children). */
export function text(node: XVal | undefined): string {
  return typeof node === 'string' ? node : '';
}
