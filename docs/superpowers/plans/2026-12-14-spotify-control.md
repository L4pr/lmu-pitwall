# Spotify control Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A music button on the Car Dash opens a screen that controls Spotify on the gaming PC (now playing, prev/play-pause/next, volume, recent playlists), through Spotify's Web API with the login held by the bridge.

**Architecture:**
- New bridge module `spotify/` holds the login and calls the Web API with ureq, blocking, from `spawn_blocking` like `pit_menu`:
  - `auth.rs`: PKCE, token store, refresh.
  - `api.rs`: the calls.
  - `mod.rs`: command handler.
- The HTTP server gets `/spotify/callback` for the login.
- The dashboard sends `spotify_*` commands over the existing WebSocket and gets a `SpotifyState` reply into a new zustand store.
- The music screen polls with `spotify_get` every 2 s only while it is open.

**Tech Stack:** Rust (ureq 2 + rustls, sha2, base64, rand, serde_json, open), React + zustand + TS.

**Spec:** `docs/superpowers/specs/2026-12-14-spotify-control-design.md`

## Global Constraints

- Redirect URI: exactly `http://127.0.0.1:<port>/spotify/callback`, with the bridge's port.
- Scopes:
  - `user-read-playback-state`
  - `user-modify-playback-state`
  - `user-read-currently-playing`
  - `user-read-recently-played`
  - `playlist-read-private`
  - `playlist-read-collaborative`
- Saved file: `%APPDATA%\LMUPitwall\spotify.json` `{ client_id, refresh_token }`; nothing on the tablet.
- Polling only while the music screen is open: 2 s, plus right after each tap.
- The volume step is 10 %; there are up to 8 playlist tiles.
- Never block telemetry: all Spotify calls go through `spawn_blocking`, with ureq timeouts of 5 s.
- Commit only when the user asks.

## Review Focus

1. **Access token expires mid-session (1 h):** the next call refreshes it silently. A 401 refreshes and retries once.
2. **Spotify not running / no device:** the state says `no_device`. Play and playlist taps target the PC's device id, from `/me/player/devices`, type `Computer`.
3. **Spotify-owned playlists (404/403 on GET playlist):** they are left out of the tiles, without an error.
4. **No internet:** the state gets `error: "Spotify not reachable"` and the screen still renders.
5. **Rate limit 429:** wait out the `Retry-After` before calling again. Calls made meanwhile answer with the last state plus an error line.

---

### Task 1: Bridge Spotify module

**Files:**
- Create:
  - `bridge/src/spotify/mod.rs`
  - `bridge/src/spotify/auth.rs`
  - `bridge/src/spotify/api.rs`
- Modify:
  - `bridge/src/main.rs` (`mod spotify;`)
  - `protocol/messages.rs`
  - `websocket/server.rs` (dispatch)
  - `http_server.rs` (callback route)

**Interfaces (produces):**
- `ClientCommand` variants:
  - `SpotifyGet`
  - `SpotifyPlaylists`
  - `SpotifySetup { client_id: String }`
  - `SpotifyConnect`
  - `SpotifyDisconnect`
  - `SpotifyControl { action: String }` (`play` | `pause` | `next` | `previous`)
  - `SpotifyVolume { percent: u8 }`
  - `SpotifyPlay { uri: String }`
  - `SpotifyLaunch`
- `ServerMessage::SpotifyState { setup: bool, connected: bool, user: Option<String>, client_id: Option<String>, redirect_uri: String, playing: Option<SpotifyNow>, volume: Option<u8>, no_device: bool, playlists: Option<Vec<SpotifyPlaylist>>, error: Option<String> }`
- `SpotifyNow { title, artist, cover: Option<String>, context_name: Option<String>, is_playing: bool }`
- `SpotifyPlaylist { uri, name, cover: Option<String> }`
- `pub fn spotify::handle(cmd: ClientCommand, port: u16) -> ServerMessage`
- `pub fn spotify::finish_login(query: &str, port: u16) -> Result<(), String>`

- [ ] **Step 1: Unit tests in `auth.rs` and `api.rs`:**
  - `pkce_challenge_matches_rfc7636_example`: verifier `dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk` → `E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM`.
  - `authorize_url_contains_encoded_redirect_and_scopes`.
  - `recent_playlists_dedups_newest_first_and_skips_non_playlists`: from a recently-played JSON fixture.
  - `now_playing_from_player_json`, plus `None` for 204.
- [ ] **Step 2:** `cargo test spotify` fails.
- [ ] **Step 3: Implement.**
  - PKCE: a 64-char random verifier, `S256` challenge base64url without padding. The verifier and state are kept in a `Mutex` until the callback.
  - Token exchange and refresh: POST form to `https://accounts.spotify.com/api/token`.
  - Keep the access token and its expiry in memory, and refresh 60 s early.
  - Recent playlists: `GET /me/player/recently-played?limit=50`, contexts of type `playlist` in order. Look the names up with `GET /playlists/{id}?fields=name,images,uri` and skip failures. Fill from `GET /me/playlists?limit=20` up to 8.
  - Cache the playlists in memory for 60 s.
  - `SpotifyLaunch` runs `open::that("spotify:")`.
  - `SpotifyConnect` runs `open::that(authorize_url)` on the PC.
  - Callback page: a short HTML "Spotify connected, you can close this tab" or the error.
- [ ] **Step 4:** `cargo test` passes, and `cargo build` too.

### Task 2: Dashboard store and wiring

**Files:**
- Create: `dashboard/src/stores/spotifyStore.ts`
- Modify:
  - `dashboard/src/hooks/useWebSocket.ts` (route `SpotifyState`)

**Interfaces:**
- `useSpotifyStore`:
  - `{ state: SpotifyState | null, playlists: SpotifyPlaylist[], loaded: boolean }`
  - `receive(m)`
  - `send(cmd)`, which also marks the store pending for an instant play/pause flip.
- [ ] **Step 1:** Implement. Optimistic updates:
  - play/pause flips `is_playing`.
  - volume sets `volume`.
- [ ] **Step 2:** `npx tsc -b` is clean.

### Task 3: Music screen and button

**Files:**
- Create: `dashboard/src/components/SpotifyScreen.tsx`
- Modify: `dashboard/src/components/CarDash.tsx`

- [ ] **Step 1:** The screen, full-screen like PitStrategy, with `onClose`:
  - Top: cover, title, artist, context.
  - Middle: big ⏮ ⏯ ⏭ buttons, and volume as − [bar] +.
  - Bottom: a grid of up to 8 tiles.
  - Status states:
    - not set up / not connected → "Connect Spotify in Settings"
    - `no_device` → "Spotify isn't open on the PC" + Start Spotify button
    - error line
  - On mount: send `spotify_get` + `spotify_playlists`, then `spotify_get` every 2 s; clear on unmount.
- [ ] **Step 2:** The Car Dash button: a rect x 380–520 at y 728 h 62, with a music-note icon, opening the screen like STRATEGY. Check that the session name doesn't overlap it ("QUALIFYING" at 40 px ends around x 330).
- [ ] **Step 3:** Check in the browser with an injected `SpotifyState` for each state.

### Task 4: Settings section

**Files:**
- Modify: `dashboard/src/components/Settings.tsx`

- [ ] **Step 1:** A "Spotify" section:
  - Steps 1–3 with the redirect URI from the state, plus a copy button.
  - A Client ID input with Save (`spotify_setup`).
  - Connect (`spotify_connect`), with the note "the login opens on the PC".
  - Once connected: "Connected as X" + Disconnect.
  - Send `spotify_get` when the section mounts.
- [ ] **Step 2:** `npm run build` passes, eslint is clean for the new files, and the browser check passes.
