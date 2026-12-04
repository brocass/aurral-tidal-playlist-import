# Tidal Playlist Import for Aurral

An [Aurral](https://github.com/lklynet/aurral) plugin that imports a playlist from Tidal.

Paste the playlist's link in Aurral's **Import playlist** dialog (Tidal app: ⋯ → Share → Copy link), pick a sync interval, and Aurral matches every track against your Library and **downloads only what's missing**. With a sync interval, Aurral re-fetches the playlist on its own schedule and follows new and removed tracks.

## Setup

1. In Aurral: **Settings > Plugins**, paste this repo's link and install **Tidal Playlist Import**.
2. Turn it on and press **Test**:
   - Without any settings it imports **public** Tidal playlists.
   - To also import **private and user-created** playlists, run [Tidarr](https://github.com/cstaelen/tidarr), log in to Tidal there, and fill in the plugin's **Tidarr URL** (and **Tidarr API key** if your Tidarr has a password). Test then reports how many playlists it can see on your account.
3. **Import playlist → Tidal** → paste a playlist link → **Load** → **Import**.

## Download source

From v0.4.0 the plugin is also a Tidal **download source** (through your Tidarr). Aurral's album-based sources can miss tracks that only exist inside other releases — remixes, singles on compilations, tracks whose Tidal credit differs from the playlist's. This source searches Tidal's **track** index instead, finds the exact song, and downloads it through Tidarr's stream. Give it a **higher priority number** (lower priority) than your album sources in Settings > Plugins so it acts as the fallback.

## Genre normalisation

From v0.5.0 the plugin also normalises genre tags on **every download**, whatever its source. Aurral stamps each downloaded file with the album's top-5 provider genres — raw names like *Leftfield*, *Tech House* or *Boom Bap* — which undoes any cleanup done before the file lands in the Library. This plugin listens for Aurral's `download.finished` event, which fires after that stamp, and rewrites the file's genre tag (FLAC `GENRE`, MP3 `TCON`, M4A `©gen`) so it holds only genres from its approved whitelist, with common aliases mapped to approved parents (`Leftfield` → Electronic, `Tech House` → House + Techno, `Boom Bap` → Hip Hop, …). A file whose only genres are unapproved keeps them.

## Notes

- Country code defaults to `US`; set it if your playlists live in another Tidal region.
- The built-in Tidal client token is the web player's public token. If Tidal ever rotates it, put a current one in the plugin's **Tidal client token** setting.
- Playlist artwork is served from `resources.tidal.com`; some server networks are blocked by that CDN, in which case imports work without cover art.
- `vendor/taglib.js` and `lib/tags.js` come from [lklynet/aurral-plugins](https://github.com/lklynet/aurral-plugins)' Metadata plugin (taglib-wasm), so genre tags are written the same way Aurral's own plugins write them.
- Plugins are in beta; expect to update this plugin when Aurral's plugin API changes.
