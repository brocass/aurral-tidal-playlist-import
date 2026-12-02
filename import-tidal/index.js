const API_BASE = "https://api.tidal.com";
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

export default {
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
};
