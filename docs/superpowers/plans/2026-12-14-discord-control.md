# Discord control Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Discord screen on the Car Dash: mute, deafen, leave, join recent voice chats.
**Architecture:** bridge module `discord/` (IPC framing + login + state, blocking, behind one Mutex like `spotify/`), a background thread that notes the current voice chat every 5 s, `discord_*` WS commands → `DiscordState`; dashboard store + screen + Settings section, mirroring Spotify.
**Tech Stack:** Rust (std named pipe via `OpenOptions`, ureq, serde_json), React + zustand.
**Spec:** `docs/superpowers/specs/2026-12-14-discord-control-design.md`

## Global Constraints
- Redirect URI `http://127.0.0.1`; scopes `rpc identify`.
- Saved: `%APPDATA%\LMUPitwall\discord.json` `{client_id, client_secret, refresh_token, user, recents}`.
- Recents: remember up to 20, show 8. Tablet polls 2 s only while the screen is open.
- AUTHORIZE runs on its own pipe connection and thread (it waits for the click).

## Review Focus
1. Discord not running → `running: false`, no error spam, reconnect when it starts.
2. Access token expired → refresh, re-AUTHENTICATE once.
3. Pipe dropped mid-call → connection reset, next call reconnects.
4. DM / group calls have no server → tile shows the channel only.
5. Leave while not in a voice chat → no error.

### Task 1: bridge `discord/` (ipc.rs, api.rs, mod.rs) + protocol + dispatch + background thread
- [ ] Tests: frame encode/decode round trip; `channel_from_json` (guild and DM); `remember` recents (front, no doubles, cap); `voice_from_json`.
- [ ] Implement; `cargo test`, clippy clean for `discord`.
### Task 2: dashboard `discordStore.ts`, `DiscordScreen.tsx`, Car Dash button, WS routing
- [ ] `npm run build`; browser check of each state with injected `DiscordState`.
### Task 3: Settings → Discord section (short)
- [ ] Build + browser check.
