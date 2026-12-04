// Normalises genre tags to an approved whitelist, like the user's
// normalize-genres.py does on the host. Aurral stamps every downloaded file
// with the album's top-5 provider genres (raw names like "Leftfield", "Tech
// House", "Boom Bap"), which un-does any earlier normalisation, so the plugin
// runs this on download.finished, after Aurral's own tag write.
import { WHITELIST, ALIASES } from "./genre-data.js";
import { kindOf, openFile, tagsOf, rewrite, UnsupportedFile } from "./tags.js";
import { Id3v2FrameIdentifiers, Id3v2FrameClassType } from "./tags.js";

// Lowercase, strip accents, and collapse punctuation to a comparable key.
export function normaliseKey(value) {
  let text = String(value ?? "")
    .normalize("NFKD")
    .replace(/[^\x00-\x7F]/g, "");
  text = text.toLowerCase();
  text = text.replace(/&/g, " and ").replace(/\+/g, " and ");
  text = text.replace(/[^a-z0-9]+/g, " ");
  return text.replace(/\s+/g, " ").trim();
}

function buildLookup() {
  const lookup = new Map();
  const put = (key, targets) => lookup.set(key, targets);
  for (const genre of WHITELIST) {
    const key = normaliseKey(genre);
    if (!lookup.has(key)) put(key, [genre]);
  }
  for (const [alias, targets] of Object.entries(ALIASES)) {
    put(
      alias,
      targets.map((target) => {
        if (WHITELIST.includes(target)) return target;
        const wanted = normaliseKey(target);
        const found = WHITELIST.find((genre) => normaliseKey(genre) === wanted);
        return found ?? target;
      }),
    );
  }
  return lookup;
}

const LOOKUP = buildLookup();

// The display names every lookup can produce, keyed by their lowercased text.
const SEGMENT_NAMES = (() => {
  const names = new Map();
  for (const targets of LOOKUP.values())
    for (const target of targets)
      if (!names.has(target.toLowerCase())) names.set(target.toLowerCase(), target);
  return names;
})();

// Split raw tag values into individual genre tokens. A spaced hyphen is a
// separator ("Indie - Pop"), but an unspaced one is part of the name
// ("Dream-Pop") and is handled by normaliseKey().
export function splitGenres(values) {
  const tokens = [];
  for (const value of values) {
    const parts = String(value).split(/\s*(?:;|,|\||\/|\\|\s+-\s+)\s*/);
    for (const part of parts) {
      const token = part.trim();
      if (token) tokens.push(token);
    }
  }
  return tokens;
}

// Split a space-joined tag into consecutive approved genres. Only accepts when
// every word of the token is consumed by a whitelist name, so unknown genres
// never get silently rewritten.
function segmentMultiGenre(token) {
  const words = token.split(" ");
  if (words.length < 2) return null;
  const result = [];
  let i = 0;
  while (i < words.length) {
    let matched = null;
    for (let length = Math.min(4, words.length - i); length > 0; length--) {
      const phrase = words.slice(i, i + length).join(" ").toLowerCase();
      if (SEGMENT_NAMES.has(phrase)) {
        matched = SEGMENT_NAMES.get(phrase);
        i += length;
        break;
      }
    }
    if (matched === null) return null;
    result.push(matched);
  }
  return result;
}

// Unique approved genres for the tokens, preserving first-seen order. Tokens
// with no approved meaning are dropped.
export function canonicalise(tokens) {
  const result = [];
  const seen = new Set();
  for (const token of tokens) {
    const key = normaliseKey(token);
    if (!key) continue;
    let targets = LOOKUP.get(key);
    if (!targets && token.includes(" ")) {
      const segmented = segmentMultiGenre(key);
      if (segmented) targets = segmented;
    }
    if (!targets) continue;
    for (const target of targets) {
      if (!seen.has(target)) {
        seen.add(target);
        result.push(target);
      }
    }
  }
  return result;
}

const GENRE_SPEC = { xiph: "GENRE", id3: "TCON", apple: "\u00A9gen" };

function texts(values) {
  return (Array.isArray(values) ? values : [values])
    .map((value) => String(value ?? "").trim())
    .filter(Boolean);
}

function id3GenreFrames(id3) {
  return id3.getFramesByIdentifier(Id3v2FrameClassType.TextInformationFrame, Id3v2FrameIdentifiers.TCON);
}

// What the file's GENRE/TCON/©gen tag holds right now, as stored values.
export function storedGenres(filePath) {
  const kind = kindOf(filePath);
  if (kind === "other") return null;
  const file = openFile(filePath);
  try {
    const tags = tagsOf(file, kind, false);
    const xiph = tags.xiph && texts(tags.xiph.getField(GENRE_SPEC.xiph));
    const id3 = tags.id3 && texts(id3GenreFrames(tags.id3)[0]?.text);
    const apple = tags.apple && texts(tags.apple.genres);
    return [xiph, id3, apple].find((values) => values && values.length) ?? [];
  } finally {
    file.dispose();
  }
}

// Rewrites the file's genre tag to the approved genres for what it holds.
// Returns { changed, before, after }, or null when the file can't be tagged.
// An empty result keeps the original tag, so files whose only genres are
// unapproved keep them, as on the host.
export async function normaliseGenreTag(filePath) {
  const kind = kindOf(filePath);
  if (kind === "other") return null;
  try {
    const stored = storedGenres(filePath);
    const tokens = splitGenres(stored);
    const approved = canonicalise(tokens);
    const before = tokens.join(";");
    const after = approved.join(";");
    if (before === after || !approved.length) return { changed: false, before, after };
    const changes = await rewrite(filePath, (file) => {
      const tags = tagsOf(file, kind, false);
      if (tags.xiph) tags.xiph.setFieldAsStrings(GENRE_SPEC.xiph, ...approved);
      if (tags.apple) tags.apple.genres = [...approved];
      if (tags.id3) {
        // ID3v2.3 has no list values, so the values join with "/", which every
        // reader treats as a separator again.
        const values = tags.id3.version >= 4 ? approved : [approved.join("/")];
        tags.id3.removeFrames(Id3v2FrameIdentifiers.TCON);
        tags.id3.setTextFrame(Id3v2FrameIdentifiers.TCON, ...values);
      }
      return [1];
    });
    return { changed: changes.length > 0, before, after };
  } catch (error) {
    if (error instanceof UnsupportedFile || /unsupported format/i.test(String(error?.message)))
      return null;
    throw error;
  }
}
