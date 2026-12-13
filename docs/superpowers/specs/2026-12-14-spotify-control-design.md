# Spotify control on the Car Dash: design

## Why

You listen to Spotify on the gaming PC while racing. Reaching for the PC
to change music means leaving the wheel and the game. The tablet already sits
next to the wheel, so it should be able to pause, skip, set the volume and
start one of your recent playlists.

## Goals

- A music button left of STRATEGY on the Car Dash opens a Spotify screen over
  the dash, the same way STRATEGY opens Pit Strategy.
- On that screen:
  - what's playing (cover, title, artist)
  - previous, play/pause, next
  - volume
  - your recent playlists; tap one and it plays
- The music plays from Spotify on the gaming PC, never on the tablet.

## Non-goals

- No searching, browsing albums or artists, track lists, queue or liked songs.
- No music screen on the PC dashboard, only on the tablet's Car Dash.
- No control through Windows media keys or the volume mixer: everything goes
  through Spotify (your choice).

## Must not

- Slow down or interrupt the telemetry. Spotify calls run on their own and
  never hold up the game data.
- Open windows on the PC by itself during a race. The browser on the PC opens
  only when you press "Connect" in Settings.
- Keep polling Spotify when nobody is looking at the music screen.

## Approaches

1. **Everything through Spotify's online service (picked).** One connection
   does it all. Each tap takes about ¼–½ s and needs internet and the one-time
   setup.
2. **Mixed:** Windows does pause, skip and volume instantly; Spotify does only
   the playlists. About twice the work, and two connections that can each fail.
   You chose 1.

## How it works

**The PC program holds the Spotify connection.**
- The tablet sends commands to the PC program over the existing connection,
  like it already does for the pit menu.
- The PC program talks to Spotify and sends back what's playing.
- Why the PC: Spotify's login has to come back to the PC (127.0.0.1), and the
  login stays on the PC.

**One-time setup (Settings → Spotify, works from the tablet or the PC):**

1. Create a free app at developer.spotify.com (Premium needed since Feb 2026).
   - Settings shows the exact Redirect URI to enter:
     `http://127.0.0.1:<port>/spotify/callback`, with the bridge's port.
   - Tick "Web API".
2. Paste the app's Client ID into Settings.
3. Press **Connect**.
   - The Spotify login opens in the PC's browser. After you accept, the page
     says you're connected and can close it.
   - The login uses PKCE, so there's no client secret to keep.
   - Settings shows "Connected as …" and has a **Disconnect** button.

**What gets saved:** the Client ID and the login (refresh token), in
`%APPDATA%\LMUPitwall\spotify.json` next to the existing config. Nothing is
stored on the tablet.

**Spotify permissions asked for:**
- read and control playback
- read recently played
- read your playlists (private and collaborative)

## The music screen

**Top: what's playing.**
- Cover, title, artist and the playlist it's playing from.
- When nothing is playing: "Nothing playing".

**Middle: controls.**
- Big previous / play-pause / next buttons, easy to hit with gloves on.
- Volume: a bar with big − and + buttons in steps of 10%. A thin slider is
  hard to hit while driving.

**Bottom: up to 8 playlist tiles (cover and name).**
- Recent playlists:
  - taken from your last 50 played songs and the playlist each came from
  - newest first, no doubles
- If there are fewer than 8, the rest come from your saved playlists.
- Tap a tile: that playlist starts on the PC.

**Close button:** back to the dash.

**States the screen handles:**
- **Not set up / not connected:** "Connect Spotify in Settings", and nothing
  else.
- **Spotify not running on the PC:** "Spotify isn't open on the PC" and a
  **Start Spotify** button. The PC program opens the Spotify app.
- **No active player:** play and playlist taps go to the Spotify app on this
  PC by its device id, so it starts even when it's been idle.
- **No internet or Spotify errors:** a short line at the top ("Spotify not
  reachable"). The rest of the dash keeps working.

**Refresh:**
- While the screen is open: what's playing every 2 s, and right after every
  tap.
- Playlists: once each time the screen opens.
- Nothing while the screen is closed.

## The button

- A compact button between the session name and STRATEGY in the dash's bottom
  row, the same style as STRATEGY, with a music icon.
- It's always there. When Spotify isn't set up, it opens the screen with the
  setup hint.

## Known limits

- Spotify-made playlists (Discover Weekly, Daily Mix and the like) may not be
  readable by new apps.
  - When their name can't be fetched, they're left out of the tiles.
  - They still play if they were already playing.
- Each tap needs internet and takes ¼–½ s.

## Left to the builder

- Exact layout and sizes on the screen.
- How to back off on Spotify's rate limits.
- How the login page on the PC looks.
- Message names between tablet and PC.
