//! Spotify control for the music screen, through Spotify's Web API.
//!
//! The bridge holds the login (see `auth`): the Spotify login can only come
//! back to `http://127.0.0.1`, which is the PC, not the tablet. Dashboards send
//! `spotify_*` commands and get a `SpotifyState` back. Nothing here runs unless
//! a dashboard asks, and every call is blocking (run from `spawn_blocking`).

mod api;
mod auth;

use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tracing::{info, warn};

use crate::protocol::messages::{ClientCommand, ServerMessage, SpotifyPlaylist};

const API: &str = "https://api.spotify.com/v1";
const TIMEOUT: Duration = Duration::from_secs(5);
/// Playlists change rarely: ask Spotify again after this long.
const PLAYLIST_CACHE: Duration = Duration::from_secs(60);
/// Spotify needs a moment before a change shows up in `GET /me/player`.
const SETTLE: Duration = Duration::from_millis(350);
/// Time for a transfer to land before starting a playlist on the PC.
const TRANSFER_SETTLE: Duration = Duration::from_millis(600);
/// How long the PC's Spotify device id is trusted before asking again.
const PC_ID_CACHE: Duration = Duration::from_secs(30);
/// Recents remembered between sessions (more than shown, so the tiles stay full).
const REMEMBER_RECENTS: usize = 20;

static PORT: AtomicU16 = AtomicU16::new(9000);
static STATE: Mutex<Option<Inner>> = Mutex::new(None);

/// The port the bridge serves on, for the redirect URI.
pub fn set_port(port: u16) {
    PORT.store(port, Ordering::Relaxed);
}

fn redirect_uri() -> String {
    format!("http://127.0.0.1:{}/spotify/callback", PORT.load(Ordering::Relaxed))
}

#[derive(Default)]
struct Inner {
    saved: auth::Saved,
    access: Option<(String, Instant)>,
    /// PKCE verifier and state of a login under way.
    login: Option<(String, String)>,
    /// Spotify asked us to slow down until then.
    wait_until: Option<Instant>,
    playlists: Option<(Vec<SpotifyPlaylist>, Instant)>,
    /// The PC's Spotify device id (None = not found), and when it was looked up.
    pc_id: Option<(Option<String>, Instant)>,
    /// Spotify-made playlists looked up through the embed info (None = unknown).
    oembed: std::collections::HashMap<String, Option<SpotifyPlaylist>>,
    agent: Option<ureq::Agent>,
}

enum Fail {
    NotConnected,
    Unreachable,
    Status(u16, Value),
    RateLimited,
}

impl Fail {
    fn message(&self) -> String {
        match self {
            Fail::NotConnected => "Spotify isn't connected".into(),
            Fail::Unreachable => "Spotify not reachable".into(),
            Fail::Status(s, body) => api::error_message(*s, body),
            Fail::RateLimited => "Spotify asked to slow down, try again shortly".into(),
        }
    }
}

fn with_state<R>(f: impl FnOnce(&mut Inner) -> R) -> R {
    let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
    let inner = guard.get_or_insert_with(|| Inner { saved: auth::Saved::load(), ..Default::default() });
    f(inner)
}

impl Inner {
    fn agent(&mut self) -> ureq::Agent {
        self.agent
            .get_or_insert_with(|| ureq::AgentBuilder::new().timeout(TIMEOUT).build())
            .clone()
    }

    fn save(&self) {
        if let Err(e) = self.saved.save() {
            warn!("Couldn't save the Spotify login: {e}");
        }
    }

    /// A valid access token, refreshing it when it's (nearly) expired.
    fn token(&mut self) -> Result<String, Fail> {
        if let Some((tok, until)) = &self.access {
            if Instant::now() < *until {
                return Ok(tok.clone());
            }
        }
        let (Some(client_id), Some(refresh)) = (self.saved.client_id.clone(), self.saved.refresh_token.clone()) else {
            return Err(Fail::NotConnected);
        };
        let resp = self.agent().post(auth::TOKEN_URL).send_form(&[
            ("grant_type", "refresh_token"),
            ("refresh_token", &refresh),
            ("client_id", &client_id),
        ]);
        match resp {
            Ok(r) => {
                let body: Value = r.into_json().map_err(|_| Fail::Unreachable)?;
                self.take_tokens(&body).ok_or(Fail::Unreachable)
            }
            Err(ureq::Error::Status(400, r)) => {
                // The login was revoked or has expired: log in again.
                let body: Value = r.into_json().unwrap_or(Value::Null);
                warn!("Spotify refused the saved login: {body}");
                self.saved.refresh_token = None;
                self.access = None;
                self.save();
                Err(Fail::NotConnected)
            }
            Err(ureq::Error::Status(s, r)) => Err(Fail::Status(s, r.into_json().unwrap_or(Value::Null))),
            Err(ureq::Error::Transport(_)) => Err(Fail::Unreachable),
        }
    }

    /// Store the tokens from a token answer; returns the access token.
    fn take_tokens(&mut self, body: &Value) -> Option<String> {
        let tok = body.get("access_token")?.as_str()?.to_string();
        let secs = body.get("expires_in").and_then(Value::as_u64).unwrap_or(3600);
        self.access = Some((tok.clone(), Instant::now() + Duration::from_secs(secs.saturating_sub(60))));
        // Spotify may hand out a new refresh token: the old one then stops working.
        if let Some(r) = body.get("refresh_token").and_then(Value::as_str) {
            if self.saved.refresh_token.as_deref() != Some(r) {
                self.saved.refresh_token = Some(r.to_string());
                self.save();
            }
        }
        Some(tok)
    }

    /// Call the Web API. `Ok(None)` for an answer without a body (204).
    fn call(&mut self, method: &str, path: &str, body: Option<Value>) -> Result<Option<Value>, Fail> {
        if self.wait_until.is_some_and(|t| Instant::now() < t) {
            return Err(Fail::RateLimited);
        }
        for attempt in 0..2 {
            let tok = self.token()?;
            let req = self
                .agent()
                .request(method, &format!("{API}{path}"))
                .set("Authorization", &format!("Bearer {tok}"));
            let resp = match &body {
                Some(b) => req.send_json(b.clone()),
                None if method == "GET" => req.call(),
                None => req.send_string(""),
            };
            match resp {
                Ok(r) => {
                    let text = r.into_string().unwrap_or_default();
                    return Ok(serde_json::from_str(&text).ok());
                }
                Err(ureq::Error::Status(401, _)) if attempt == 0 => {
                    // Token expired early: get a new one and try once more.
                    self.access = None;
                }
                Err(ureq::Error::Status(429, r)) => {
                    let secs = r.header("Retry-After").and_then(|v| v.parse().ok()).unwrap_or(5u64);
                    self.wait_until = Some(Instant::now() + Duration::from_secs(secs.min(120)));
                    return Err(Fail::RateLimited);
                }
                Err(ureq::Error::Status(s, r)) => {
                    return Err(Fail::Status(s, r.into_json().unwrap_or(Value::Null)));
                }
                Err(ureq::Error::Transport(_)) => return Err(Fail::Unreachable),
            }
        }
        Err(Fail::NotConnected)
    }

    /// The Spotify app on this PC: its device id and volume.
    fn pc_device(&mut self) -> Result<Option<(String, Option<u8>)>, Fail> {
        let host = std::env::var("COMPUTERNAME").unwrap_or_default();
        let dev = self.call("GET", "/me/player/devices", None)?.and_then(|d| api::pick_device(&d, &host));
        self.pc_id = Some((dev.as_ref().map(|(id, _)| id.clone()), Instant::now()));
        Ok(dev)
    }

    /// The PC's Spotify device id, looked up at most every [`PC_ID_CACHE`]
    /// while it's found (and on every call while it isn't).
    fn pc_id(&mut self) -> Result<Option<String>, Fail> {
        if let Some((Some(id), at)) = &self.pc_id {
            if at.elapsed() < PC_ID_CACHE {
                return Ok(Some(id.clone()));
            }
        }
        Ok(self.pc_device()?.map(|(id, _)| id))
    }

    /// Id of the device Spotify plays on now, if any.
    fn active_device(&mut self) -> Result<Option<String>, Fail> {
        Ok(self.call("GET", "/me/player", None)?.and_then(|p| api::player_device(&p)).map(|(id, _)| id))
    }

    /// Move playback to the PC (Spotify ignores "play on this device" while
    /// another device holds the playback: it has to be transferred).
    fn transfer_to(&mut self, pc: &str, play: bool) -> Result<(), Fail> {
        self.call("PUT", "/me/player", Some(json!({ "device_ids": [pc], "play": play })))?;
        Ok(())
    }

    fn playlists(&mut self) -> Result<Vec<SpotifyPlaylist>, Fail> {
        if let Some((list, at)) = &self.playlists {
            if at.elapsed() < PLAYLIST_CACHE {
                return Ok(list.clone());
            }
        }
        let recent_json = self.call("GET", "/me/player/recently-played?limit=50", None)?.unwrap_or(Value::Null);
        let mut recent = Vec::new();
        for uri in api::recent_contexts(&recent_json) {
            if recent.len() >= api::MAX_PLAYLISTS {
                break;
            }
            let Some((kind, id)) = api::context_kind(&uri) else { continue };
            match kind {
                api::Kind::LikedSongs => recent.push(api::liked_songs(&uri)),
                api::Kind::Playlist => match self.call("GET", &format!("/playlists/{id}?fields=uri,name,images"), None) {
                    Ok(Some(v)) => recent.extend(api::playlist_from_json(&v)),
                    // Spotify's own playlists (Daily Mix, Discover Weekly…) can't be
                    // read by new apps: take their name and cover from the embed info.
                    Ok(None) | Err(Fail::Status(..)) => recent.extend(self.embed_info(&uri, kind, id)),
                    Err(e) => return Err(e),
                },
                // Albums and artists: the embed info has their name and cover too,
                // without using up Web API calls.
                api::Kind::Album | api::Kind::Artist => recent.extend(self.embed_info(&uri, kind, id)),
            }
        }
        // Only what you really played: the fresh recents, filled up with the
        // ones seen before (newest first), never with old saved playlists.
        let remembered = api::remember(&recent, &self.saved.recents, REMEMBER_RECENTS);
        if remembered != self.saved.recents {
            self.saved.recents = remembered.clone();
            self.save();
        }
        let shown: Vec<_> = remembered.into_iter().take(api::MAX_PLAYLISTS).collect();
        self.playlists = Some((shown.clone(), Instant::now()));
        Ok(shown)
    }

    /// Name and cover of a playlist, album or artist from Spotify's public
    /// embed info (no login needed). Remembered, so it's asked once per item.
    fn embed_info(&mut self, uri: &str, kind: api::Kind, id: &str) -> Option<SpotifyPlaylist> {
        if let Some(p) = self.oembed.get(uri) {
            return p.clone();
        }
        let url = format!("https://open.spotify.com/oembed?url=https://open.spotify.com/{}/{id}", kind.web_path());
        let p = match self.agent().get(&url).call() {
            Ok(r) => r.into_json::<Value>().ok().and_then(|v| api::playlist_from_oembed(uri, &v)),
            // Not reachable now: try again next time rather than remember nothing.
            Err(ureq::Error::Transport(_)) => return None,
            Err(_) => None,
        };
        self.oembed.insert(uri.to_string(), p.clone());
        p
    }

    fn context_name(&self, uri: &str) -> Option<String> {
        self.playlists.as_ref()?.0.iter().find(|p| p.uri == uri).map(|p| p.name.clone())
    }

    /// The reply for every command: login status, what's playing, and the
    /// playlists when asked for.
    fn state(&mut self, with_playlists: bool, error: Option<String>) -> ServerMessage {
        let mut msg = SpotifyMsg {
            error,
            ..Default::default()
        };
        if self.saved.refresh_token.is_some() {
            if let Err(e) = self.fill(&mut msg, with_playlists) {
                msg.error.get_or_insert(e.message());
            }
        }
        ServerMessage::SpotifyState {
            setup: self.saved.client_id.is_some(),
            connected: self.saved.refresh_token.is_some(),
            user: self.saved.user.clone(),
            client_id: self.saved.client_id.clone(),
            redirect_uri: redirect_uri(),
            playing: msg.playing,
            volume: msg.volume,
            no_device: msg.no_device,
            playlists: msg.playlists,
            error: msg.error,
        }
    }

    fn fill(&mut self, msg: &mut SpotifyMsg, with_playlists: bool) -> Result<(), Fail> {
        if with_playlists {
            msg.playlists = Some(self.playlists()?);
        }
        match self.call("GET", "/me/player", None)? {
            Some(player) => {
                let device = api::player_device(&player).map(|(id, _)| id);
                let pc = self.pc_id()?;
                // Playing elsewhere and no Spotify on the PC to move it to.
                msg.no_device = pc.is_none();
                let on_pc = pc.is_some() && device == pc;
                msg.playing = api::now_playing(&player).map(|mut now| {
                    now.context_name = api::context_uri(&player).and_then(|u| self.context_name(&u));
                    now.on_pc = on_pc;
                    now
                });
                msg.volume = api::player_volume(&player);
            }
            None => {
                // Nothing active: is the Spotify app on the PC there at all?
                match self.pc_device()? {
                    Some((_, vol)) => msg.volume = vol,
                    None => msg.no_device = true,
                }
            }
        }
        Ok(())
    }

    /// Play/pause/skip/volume/playlist. Play goes to the PC's Spotify app, so
    /// it also starts there when it has been idle.
    fn act(&mut self, cmd: &ClientCommand) -> Result<(), Fail> {
        match cmd {
            ClientCommand::SpotifyControl { action } => match action.as_str() {
                "play" => {
                    let Some(pc) = self.pc_id()? else {
                        return Err(Fail::Status(404, Value::Null));
                    };
                    if self.active_device()?.as_deref() == Some(pc.as_str()) {
                        self.call("PUT", "/me/player/play", None)?;
                    } else {
                        // Playing (or paused) on another device, or idle: bring it here.
                        self.transfer_to(&pc, true)?;
                    }
                }
                "pause" => {
                    self.call("PUT", "/me/player/pause", None)?;
                }
                "next" => {
                    self.call("POST", "/me/player/next", None)?;
                }
                "previous" => {
                    self.call("POST", "/me/player/previous", None)?;
                }
                _ => {}
            },
            ClientCommand::SpotifyVolume { percent } => {
                self.call("PUT", &format!("/me/player/volume?volume_percent={}", (*percent).min(100)), None)?;
            }
            ClientCommand::SpotifyPlay { uri } => {
                let Some(id) = self.pc_id()? else {
                    return Err(Fail::Status(404, Value::Null));
                };
                if self.active_device()?.as_deref() != Some(id.as_str()) {
                    // Make the PC the active device first, then start the playlist there.
                    self.transfer_to(&id, false)?;
                    std::thread::sleep(TRANSFER_SETTLE);
                }
                self.call(
                    "PUT",
                    &format!("/me/player/play?device_id={}", auth::enc(&id)),
                    Some(json!({ "context_uri": uri })),
                )?;
            }
            _ => {}
        }
        Ok(())
    }
}

#[derive(Default)]
struct SpotifyMsg {
    playing: Option<crate::protocol::messages::SpotifyNow>,
    volume: Option<u8>,
    no_device: bool,
    playlists: Option<Vec<SpotifyPlaylist>>,
    error: Option<String>,
}

/// Handle a `spotify_*` command (blocking: call from `spawn_blocking`).
pub fn handle(cmd: ClientCommand) -> ServerMessage {
    with_state(|s| match &cmd {
        ClientCommand::SpotifyGet => s.state(false, None),
        ClientCommand::SpotifyPlaylists => s.state(true, None),
        ClientCommand::SpotifySetup { client_id } => {
            let id = client_id.trim().to_string();
            if s.saved.client_id.as_deref() != Some(id.as_str()) {
                // Another Spotify app: the old login doesn't belong to it.
                s.saved = auth::Saved { client_id: (!id.is_empty()).then_some(id), ..Default::default() };
                s.access = None;
                s.playlists = None;
                s.save();
            }
            s.state(false, None)
        }
        ClientCommand::SpotifyConnect => {
            let Some(client_id) = s.saved.client_id.clone() else {
                return s.state(false, Some("Save your Client ID first".into()));
            };
            let verifier = auth::random_string(64);
            let state = auth::random_string(16);
            let url = auth::authorize_url(&client_id, &redirect_uri(), &verifier, &state);
            s.login = Some((verifier, state));
            let error = open::that(&url).err().map(|e| format!("Couldn't open the browser on the PC: {e}"));
            info!("Spotify login opened in the browser on this PC");
            s.state(false, error)
        }
        ClientCommand::SpotifyDisconnect => {
            s.saved.refresh_token = None;
            s.saved.user = None;
            // The next login may be another account.
            s.saved.recents.clear();
            s.access = None;
            s.playlists = None;
            s.save();
            s.state(false, None)
        }
        ClientCommand::SpotifyLaunch => {
            let error = open::that("spotify:").err().map(|e| format!("Couldn't start Spotify: {e}"));
            s.state(false, error)
        }
        _ => {
            let error = s.act(&cmd).err().map(|e| e.message());
            if error.is_none() {
                std::thread::sleep(SETTLE);
            }
            s.state(false, error)
        }
    })
}

/// The browser came back from the Spotify login with `query`: trade the code
/// for the login and save it.
pub fn finish_login(query: &str) -> Result<(), String> {
    if let Some(err) = auth::query_param(query, "error") {
        return Err(if err == "access_denied" { "You didn't allow access".into() } else { err });
    }
    let code = auth::query_param(query, "code").ok_or("No code from Spotify")?;
    let state = auth::query_param(query, "state").unwrap_or_default();
    with_state(|s| {
        let (verifier, expected) = s.login.take().ok_or("No login was started: press Connect again")?;
        if state != expected {
            return Err("This login doesn't match: press Connect again".into());
        }
        let client_id = s.saved.client_id.clone().ok_or("No Client ID saved")?;
        let body: Value = s
            .agent()
            .post(auth::TOKEN_URL)
            .send_form(&[
                ("grant_type", "authorization_code"),
                ("code", &code),
                ("redirect_uri", &redirect_uri()),
                ("client_id", &client_id),
                ("code_verifier", &verifier),
            ])
            .map_err(|e| match e {
                ureq::Error::Status(_, r) => {
                    let b: Value = r.into_json().unwrap_or(Value::Null);
                    b.get("error_description").and_then(Value::as_str).unwrap_or("Spotify refused the login").to_string()
                }
                ureq::Error::Transport(_) => "Spotify not reachable".to_string(),
            })?
            .into_json()
            .map_err(|e| e.to_string())?;
        s.take_tokens(&body).ok_or("Spotify sent no login")?;
        if s.saved.refresh_token.is_none() {
            return Err("Spotify sent no lasting login".into());
        }
        s.saved.user = s
            .call("GET", "/me", None)
            .ok()
            .flatten()
            .and_then(|me| me.get("display_name").or(me.get("id")).and_then(Value::as_str).map(String::from));
        s.playlists = None;
        s.save();
        info!("Spotify connected as {:?}", s.saved.user);
        Ok(())
    })
}

/// The page the browser shows after the login.
pub fn callback_page(result: &Result<(), String>) -> String {
    let (title, text) = match result {
        Ok(()) => ("Spotify connected", "You can close this tab and go back to racing.".to_string()),
        Err(e) => ("Spotify not connected", format!("{}. Try Connect again in PitWall's Settings.", html_escape(e))),
    };
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>{title}</title></head>\
         <body style=\"background:#0f0f0f;color:#f5f5f5;font-family:sans-serif;display:flex;\
         align-items:center;justify-content:center;height:100vh;margin:0\"><div style=\"text-align:center\">\
         <h1 style=\"color:#facc15\">{title}</h1><p>{text}</p></div></body></html>"
    )
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}
