# Tidal Playlist Import for Aurral

An [Aurral](https://github.com/lklynet/aurral) plugin that imports a playlist from Tidal.

Paste the playlist's link in Aurral's **Import playlist** dialog (Tidal app: ⋯ → Share → Copy link), pick a sync interval, and Aurral matches every track against your Library and **downloads only what's missing**. With a sync interval, Aurral re-fetches the playlist on its own schedule and follows new and removed tracks.

## Setup

1. In Aurral: **Settings > Plugins**, paste this repo's link and install **Tidal Playlist Import**.
2. Turn it on and press **Test**:
   - Without any settings it imports **public** Tidal playlists.
   - To also import **private and user-created** playlists, run [Tidarr](https://github.com/cstaelen/tidarr), log in to Tidal there, and fill in the plugin's **Tidarr URL** (and **Tidarr API key** if your Tidarr has a password). Test then reports how many playlists it can see on your account.
3. **Import playlist → Tidal** → paste a playlist link → **Load** → **Import**.

## Notes

- Country code defaults to `US`; set it if your playlists live in another Tidal region.
- The built-in Tidal client token is the web player's public token. If Tidal ever rotates it, put a current one in the plugin's **Tidal client token** setting.
- Playlist artwork is served from `resources.tidal.com`; some server networks are blocked by that CDN, in which case imports work without cover art.
- Plugins are in beta; expect to update this plugin when Aurral's plugin API changes.
