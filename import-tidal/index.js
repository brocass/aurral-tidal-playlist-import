const API_BASE = "https://api.tidal.com";
import { normaliseGenreTag } from "./lib/genres.js";
import { sweepGenres } from "./lib/sweep.js";
const BUILT_IN_TOKEN = "gsFXkJqGrUNoYMQPZe4k3WKwijnrp8iGSwn3bApe";
const MAX_TRACKS = 5000;
const MAX_PLAYLISTS = 500;
const PAGE_SIZE = 100;
const PLAYLIST_PAGE = 50;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const TIDAL_PLAYLIST_URL_RE = new RegExp("(?:^|/)playlist/(" + UUID + ")", "i");

function playlistIdFromUrl(url) {
  let text = url;
  try { text = new URL(url).pathname; } catch {}
  let match = text.match(TIDAL_PLAYLIST_URL_RE);
  if (!match) match = String(url).match(TIDAL_PLAYLIST_URL_RE);
  if (!match) {
    const kind = String(url).match(/\/(track|album|artist|video|mix)\//i);
    if (kind) {
      throw new Error("That's a " + kind[1] + " link. Paste a link to a playlist: open the playlist in Tidal, choose Share, and copy its link.");
    }
    throw new Error("That link doesn't point at a Tidal playlist. In Tidal, open the playlist, choose Share, and paste its link here (like https://tidal.com/browse/playlist/<id>).");
  }
  return match[1];
}

function countryCode(settings) {
  return String(settings.countryCode || "").trim() || "US";
}

function tidarrBase(settings) {
  let base = String(settings.tidarrUrl || "").trim();
  if (!base) return null;
  if (!/^https?:\/\//i.test(base)) base = "http://" + base;
  return base.replace(/\/+$/, "");
}

function tidarrKey(settings) {
  return String(settings.tidarrApiKey || "").trim();
}

function publicToken(settings) {
  return String(settings.token || "").trim() || BUILT_IN_TOKEN;
}

async function readJson(response) {
  try { return await response.json(); } catch { return null; }
}

async function httpGet(url, headers, what) {
  let response;
  try {
    response = await fetch(url, { headers });
  } catch (e) {
    const cause = e && e.cause && (e.cause.code || e.cause.message);
    throw new Error("Couldn't reach " + what + " (" + (cause || "network error") + "). Check the URL in the settings.");
  }
  return response;
}

// Fetches a Tidal v1 path either through Tidarr (the user's own account,
// so private playlists work) or directly with the public client token.
async function apiGet(path, settings) {
  const tidarr = tidarrBase(settings);
  if (tidarr) {
    const tidarrHeaders = { Accept: "application/json" };
    const key = tidarrKey(settings);
    if (key) tidarrHeaders["X-Api-Key"] = key;
    const response = await httpGet(tidarr + "/proxy/tidal" + path, tidarrHeaders, "your Tidarr server");
    const body = await readJson(response);
    if (response.ok) return body;
    if (response.status === 401) {
      throw new Error(body && body.userMessage ? "Tidarr: " + body.userMessage : "Tidarr answered 401. Log in to Tidal in Tidarr.");
    }
    if (response.status === 403) {
      throw new Error("Tidarr rejected the request. Check the Tidarr URL and API key in the settings.");
    }
    if (response.status === 502) {
      throw new Error("Tidarr couldn't reach Tidal. Check that Tidarr can reach the internet.");
    }
    const message = body && body.userMessage ? ": " + body.userMessage : "";
    throw new Error("Tidarr answered " + response.status + message);
  }

  const response = await httpGet(API_BASE + path, {
    "x-tidal-token": publicToken(settings), "User-Agent": "aurral-import-tidal/1.0", Accept: "application/json",
  }, "Tidal");
  const body = await readJson(response);
  if (response.ok) return body;
  if (response.status === 404 && body && body.subStatus === 2001) {
    throw new Error("Tidal couldn't find that playlist. Only public playlists can be imported, unless you set up a Tidarr server in the plugin's settings.");
  }
  if (response.status === 401) {
    throw new Error("Tidal rejected the client token. Set your own Tidal client token in the plugin's settings, or set up a Tidarr server.");
  }
  if (response.status === 403) {
    throw new Error("Tidal blocked the request (403). The token may be invalid, or Tidal blocks this server's network.");
  }
  if (response.status === 429) {
    throw new Error("Tidal rate limited the plugin. Try again in a little while.");
  }
  const message = body && body.userMessage ? ": " + body.userMessage : "";
  throw new Error("Tidal answered " + response.status + message);
}

async function tidarrApiGet(path, settings) {
  const tidarr = tidarrBase(settings);
  if (!tidarr) throw new Error("No Tidarr URL set.");
  const tidarrHeaders = { Accept: "application/json" };
  const key = tidarrKey(settings);
  if (key) tidarrHeaders["X-Api-Key"] = key;
  const response = await httpGet(tidarr + "/proxy/tidal" + path, tidarrHeaders, "your Tidarr server");
  const body = await readJson(response);
  if (response.ok) return body;
  if (response.status === 401) {
    throw new Error(body && body.userMessage ? "Tidarr: " + body.userMessage : "Tidarr answered 401. Log in to Tidal in Tidarr.");
  }
  const message = body && body.userMessage ? ": " + body.userMessage : "";
  throw new Error("Tidarr answered " + response.status + message);
}

// Aurral's API is no longer used: playlists are imported one at a time from
// the Import dialog, which already compares against the Library and queues
// only what's missing.

function artistNames(item) {
  const seen = new Set();
  const names = [];
  const from = item.artists || (item.artist ? [item.artist] : []);
  for (const artist of from) {
    const name = artist && artist.name;
    if (name && !seen.has(name)) { seen.add(name); names.push(name); }
  }
  return names;
}

function trackFromItem(entry) {
  const item = entry.item || entry;
  const names = artistNames(item);
  let title = item.title || "";
  if (item.version && !title.toLowerCase().includes(String(item.version).toLowerCase())) {
    title += " (" + item.version + ")";
  }
  return {
    title,
    artist: names.join(", ") || "Unknown artist",
    album: item.album && item.album.title ? item.album.title : null,
    durationMs: item.duration ? Math.round(item.duration * 1000) : null,
  };
}

function artworkUrl(image) {
  if (!image) return null;
  return "https://resources.tidal.com/images/" + image + "/640x640.jpg";
}

function probePath(settings) {
  return "/v1/playlists/00000000-0000-0000-0000-000000000000?countryCode=" + countryCode(settings);
}

async function fetchPlaylistTracks(id, settings) {
  const country = countryCode(settings);
  const playlist = await apiGet("/v1/playlists/" + id + "?countryCode=" + country, settings);
  if (!playlist || !playlist.title) throw new Error("Tidal answered with no playlist data.");

  const tracks = [];
  let offset = 0;
  let total = null;
  while (total === null || tracks.length < Math.min(total, MAX_TRACKS)) {
    const page = await apiGet("/v1/playlists/" + id + "/items?countryCode=" + country + "&limit=" + PAGE_SIZE + "&offset=" + offset, settings);
    const items = (page && page.items) || [];
    for (const entry of items) {
      if (tracks.length >= MAX_TRACKS) break;
      tracks.push(trackFromItem(entry));
    }
    if (total === null) total = typeof page.totalNumberOfItems === "number" ? page.totalNumberOfItems : tracks.length;
    if (items.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  return { name: playlist.title, artworkUrl: artworkUrl(playlist.image), tracks };
}

// The playlists on the Tidal account Tidarr is logged in to.
// Used by test to confirm the account link works.
async function accountPlaylists(settings) {
  const country = countryCode(settings);
  const session = await tidarrApiGet("/v1/sessions?countryCode=" + country, settings);
  const userId = session && session.userId;
  if (!userId) throw new Error("Tidarr's Tidal login gave no user id.");

  const playlists = [];
  let offset = 0;
  for (;;) {
    const page = await tidarrApiGet("/v1/users/" + userId + "/playlists?countryCode=" + country + "&limit=" + PLAYLIST_PAGE + "&offset=" + offset, settings);
    const items = (page && page.items) || [];
    for (const item of items) {
      if (item && item.uuid && item.title) {
        playlists.push({ uuid: item.uuid, title: String(item.title).trim(), numberOfItems: Number(item.numberOfItems) || 0 });
      }
    }
    if (items.length < PLAYLIST_PAGE || playlists.length >= MAX_PLAYLISTS) break;
    offset += PLAYLIST_PAGE;
  }
  return playlists;
}

// A track-level source: finds and downloads the exact Tidal track through
// Tidarr, for songs an album search can't reach — remixes that live on
// another release, singles only on compilations, shuffled artist credits.
// Aurral keeps trying higher-priority album sources first and still checks
// the file it gets back.
function cleanText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function trackSearchQueries(track) {
  const artist = cleanText(track.artist);
  const title = cleanText(track.title);
  const album = cleanText(track.album);
  const queries = [];
  const add = (value) => {
    const query = cleanText(value);
    if (query && !queries.some((seen) => seen.toLowerCase() === query.toLowerCase())) queries.push(query);
  };
  if (artist && title) add(artist + " " + title);
  // Tidal credits sometimes hide in the title: "Daffofillic - Ubalist" by
  // Mause. Try both halves as artist, and the halves alone.
  const halves = title.split(/\s+[-–—]\s+/);
  if (halves.length > 1) {
    const left = cleanText(halves[0]);
    const right = cleanText(halves[halves.length - 1]);
    if (artist && right) add(artist + " " + right);
    if (left && right) add(left + " " + right);
    add(right);
  }
  if (title) add(title);
  if (album && title) add(album + " " + title);
  if (artist && album) add(artist + " " + album);
  return queries.slice(0, 6);
}

async function tidalTrackSearch(query, settings) {
  const tidarr = tidarrBase(settings);
  if (!tidarr) throw new Error("This download source needs a Tidarr URL in the plugin's settings.");
  const tidarrHeaders = { Accept: "application/json" };
  const key = tidarrKey(settings);
  if (key) tidarrHeaders["X-Api-Key"] = key;
  const path = "/proxy/tidal/v2/search?query=" + encodeURIComponent(query) + "&countryCode=" + countryCode(settings) + "&limit=20&offset=0";
  const response = await httpGet(tidarr + path, tidarrHeaders, "your Tidarr server");
  const body = await readJson(response);
  if (response.ok) return (body && body.tracks && body.tracks.items) || [];
  if (response.status === 401) {
    throw new Error(body && body.userMessage ? "Tidarr: " + body.userMessage : "Tidarr answered 401. Log in to Tidal in Tidarr.");
  }
  if (response.status === 403) {
    throw new Error("Tidarr rejected the request. Check the Tidarr URL and API key in the settings.");
  }
  if (response.status === 502) {
    throw new Error("Tidarr couldn't reach Tidal. Check that Tidarr can reach the internet.");
  }
  const message = body && body.userMessage ? ": " + body.userMessage : "";
  throw new Error("Tidarr answered " + response.status + message);
}

function trackSearchResult(t) {
  const names = artistNames(t);
  let title = cleanText(t.title);
  if (t.version && !title.toLowerCase().includes(String(t.version).toLowerCase())) {
    title += " (" + t.version + ")";
  }
  return {
    id: String(t.id),
    title,
    artist: names.join(", ") || "Unknown artist",
    album: t.album && t.album.title ? t.album.title : null,
    durationMs: t.duration ? Math.round(t.duration * 1000) : null,
    format: "flac",
    data: { trackId: t.id },
  };
}

const STREAM_EXTENSIONS = [
  ["flac", ".flac"],
  ["mp4", ".m4a"],
  ["aac", ".aac"],
  ["mpeg", ".mp3"],
  ["ogg", ".ogg"],
  ["wav", ".wav"],
];

const tidalTrackSource = {
  async search({ settings, track }) {
    const seen = new Set();
    const results = [];
    for (const query of trackSearchQueries(track)) {
      const items = await tidalTrackSearch(query, settings);
      for (const item of items) {
        if (!item || item.id == null || item.streamReady === false) continue;
        const id = String(item.id);
        if (seen.has(id)) continue;
        seen.add(id);
        results.push(trackSearchResult(item));
        if (results.length >= 50) break;
      }
      if (results.length >= 50) break;
    }
    return results;
  },

  async download({ settings, result, directory }) {
    const tidarr = tidarrBase(settings);
    if (!tidarr) throw new Error("This download source needs a Tidarr URL in the plugin's settings.");
    const trackId = result && result.data && result.data.trackId;
    if (!trackId) throw new Error("The search result carries no Tidal track id.");

    const tidarrHeaders = { Accept: "application/json" };
    const key = tidarrKey(settings);
    if (key) tidarrHeaders["X-Api-Key"] = key;
    const signResponse = await httpGet(tidarr + "/api/stream/sign/" + encodeURIComponent(String(trackId)), tidarrHeaders, "your Tidarr server");
    const signBody = await readJson(signResponse);
    if (!signResponse.ok || !signBody || !signBody.url) {
      const message = signBody && signBody.message ? ": " + signBody.message : "";
      throw new Error("Tidarr couldn't sign a stream for track " + trackId + " (HTTP " + signResponse.status + message + "). Log in to Tidal in Tidarr and check the track is playable.");
    }
    const audio = await httpGet(tidarr + signBody.url, {}, "your Tidarr server");
    if (!audio.ok) throw new Error("Tidarr's stream answered " + audio.status + " for track " + trackId + ".");
    const contentType = String(audio.headers.get("content-type") || "").toLowerCase();
    if (!contentType.includes("audio") && !contentType.includes("video")) {
      throw new Error("Tidarr streamed " + (contentType || "an unknown type") + " instead of audio for track " + trackId + ".");
    }
    const ext = (STREAM_EXTENSIONS.find(([needle]) => contentType.includes(needle)) || [null, ".flac"])[1];
    const buffer = Buffer.from(await audio.arrayBuffer());
    const name = (cleanText(result.artist) + " - " + cleanText(result.title) + ext)
      .replace(/[\\/:*?"<>|]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 150);
    const { writeFile } = await import("node:fs/promises");
    await writeFile(directory + "/" + name, buffer);
    console.log("Downloaded Tidal track " + trackId + " (" + Math.round(buffer.length / 1024) + " KB) through Tidarr's stream.");
    return { path: name };
  },
};

export default {
  events: {
    // Aurral stamps every downloaded file with the album's top-5 provider
    // genres right before this event fires, so this is the one hook that
    // always runs after the stamp: it rewrites the genre tag to the approved
    // whitelist. Files whose only genres are unapproved keep them. Never
    // throws: a failed file just logs, since three failures turn the plugin
    // off.
    async "download.finished"({ track }) {
      const filePath = track && track.path;
      if (!filePath) return;
      try {
        const result = await normaliseGenreTag(filePath);
        if (!result) {
          console.log("Skipped genre normalisation for " + filePath + ": a format the plugin can't tag.");
        } else if (result.changed) {
          console.log("Genres for " + filePath + ": " + (result.before || "<none>") + " -> " + result.after);
        }
      } catch (error) {
        console.log("Could not normalise the genres of " + filePath + ": " + (error && error.message ? error.message : error));
      }
    },
  },

  async test({ settings }) {
    const response = await httpGet(API_BASE + probePath(settings), {
      "x-tidal-token": publicToken(settings), "User-Agent": "aurral-import-tidal/1.0",
    }, "Tidal");
    const body = await readJson(response);
    const directOk = response.ok || (response.status === 404 && body && body.subStatus === 2001);
    if (!directOk) {
      if (response.status === 401) {
        throw new Error("Tidal rejected the client token. Set your own Tidal client token in the plugin's settings, or set up a Tidarr server.");
      }
      if (response.status === 403) {
        throw new Error("Tidal blocked the request (403). The token may be invalid, or Tidal blocks this server's network.");
      }
      const message = body && body.userMessage ? ": " + body.userMessage : "";
      throw new Error("Tidal answered " + response.status + message);
    }

    const tidarr = tidarrBase(settings);
    if (!tidarr) return { message: "Connected to Tidal. Set a Tidarr URL to link your Tidal account." };

    const playlists = await accountPlaylists(settings);
    return { message: "Linked to your Tidal account through Tidarr. Your account has " + playlists.length + " playlist" + (playlists.length === 1 ? "" : "s") + "; paste any playlist's link in Import playlist." };
  },

  importList: {
    async fetch({ url, settings }) {
      return fetchPlaylistTracks(playlistIdFromUrl(url), settings);
    },
  },

  // Every 15 minutes, normalise the genre tags of every library file changed
  // since the last run. Downloads through Aurral's pipeline are already fixed
  // by the download.finished event; the sweep catches the rest — Lidarr
  // imports its own downloads into the Library folder and tags them with its
  // own genres after the event could ever fire, and so do any manual copies.
  async scheduled({ libraryFolder, dataFolder }) {
    try {
      const summary = await sweepGenres({ libraryFolder, dataFolder });
      if (summary.changed || summary.candidates) {
        console.log(
          "Genre sweep: " + summary.checked + " of " + summary.candidates +
            " changed file(s) checked, " + summary.changed + " normalised.",
        );
      }
    } catch (error) {
      console.log("Genre sweep failed: " + (error && error.message ? error.message : error));
    }
  },

  downloadSource: tidalTrackSource,
};
