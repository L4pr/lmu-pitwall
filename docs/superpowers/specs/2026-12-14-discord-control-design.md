# Discord control on the Car Dash: design

## Why
While racing you want to mute/deafen yourself, leave a voice chat and rejoin
recent ones without reaching for the PC.

## What
- Headset button next to the music button opens a Discord screen over the dash.
- Top: the voice chat you're in (channel · server) and a big LEAVE.
- Middle: big MUTE and DEAFEN toggles, red when on, in sync with Discord.
- Bottom-left: who is in the voice chat. Bottom-right: per-app volume (LMU, Discord, Spotify), vertical bars.
- The 4 most recent voice chats, newest first; tap to join (switches).
- States: not set up / not connected → points to Settings; Discord not running
  → says so; errors in the status line.
- Settings → Discord: short setup (create an app, Redirect `http://127.0.0.1`,
  paste Client ID + Client Secret, Connect, click Authorize in Discord).

## How
- The bridge talks to the Discord app over its local RPC pipe
  (`\\.\pipe\discord-ipc-N`), as the owner of a Discord app the user creates
  (RPC is gated by Discord except for an app's own owner/testers).
- Login: RPC `AUTHORIZE` (scopes `rpc`, `identify`) shows Authorize in Discord;
  the code is exchanged at `discord.com/api/oauth2/token` with the client
  secret; `AUTHENTICATE` with the access token; refresh token kept.
- Commands: `GET_SELECTED_VOICE_CHANNEL`, `GET_VOICE_SETTINGS`,
  `SET_VOICE_SETTINGS {mute|deaf}`, `SELECT_VOICE_CHANNEL {channel_id|null, force}`,
  `GET_GUILD` (server names).
- Recents: Discord offers none, so the bridge remembers voice chats you join
  (checked every 5 s while Discord and the login are there), up to 20, in
  `%APPDATA%\LMUPitwall\discord.json` with the login.
- The tablet sends `discord_*` commands over the WebSocket and gets
  `DiscordState`; it polls every 2 s only while the screen is open.

## Approaches
Discord RPC (picked: does mute, deafen, join, leave) vs. sending Discord's
hotkeys (mute/deafen only, no join/leave) vs. a user-token selfbot (against
Discord's rules, rejected).

## Limits
- Recents start empty and fill as you join voice chats while PitWall runs.
- Discord calls RPC a beta and could restrict it further.
