//! Discord control for the Discord screen, through the Discord app's local RPC.
//!
//! Discord only opens RPC to apps it approved, and to an app's own owner: the
//! user creates a Discord app and logs in with it. The login asks "Authorize"
//! inside the Discord app; the code is traded for tokens with the app's client
//! secret. Dashboards send `discord_*` commands and get a `DiscordState` back.
//! Every call is blocking (run from `spawn_blocking`); one watcher thread notes
//! the voice chat you're in for the recents.

mod api;
mod ipc;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tracing::{info, warn};

use crate::protocol::messages::{ClientCommand, DiscordChannel, DiscordMember, ServerMessage};

const TOKEN_URL: &str = "https://discord.com/api/oauth2/token";
/// Must be one of the Redirects of the user's Discord app (OAuth2 page).
const REDIRECT_URI: &str = "http://127.0.0.1";
const SCOPES: [&str; 2] = ["rpc", "identify"];
const TIMEOUT: Duration = Duration::from_secs(10);
/// How often the watcher notes the voice chat you're in.
const WATCH_EVERY: Duration = Duration::from_secs(5);
/// Voice chats remembered (more than shown, so the tiles stay full).
const REMEMBER: usize = 20;

static STATE: Mutex<Option<Inner>> = Mutex::new(None);
/// "Authorize" is showing in Discord (the login runs on its own thread).
static AUTHORIZING: AtomicBool = AtomicBool::new(false);

/// What survives a restart, in `%APPDATA%\LMUPitwall\discord.json` (encrypted).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Saved {
    client_id: Option<String>,
    client_secret: Option<String>,
    refresh_token: Option<String>,
    user: Option<String>,
    recents: Vec<DiscordChannel>,
}

fn saved_path() -> PathBuf {
    let base = std::env::var("APPDATA").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("."));
    base.join("LMUPitwall").join("discord.json")
}

impl Saved {
    fn load() -> Self {
        crate::secret_file::read(&saved_path()).and_then(|d| serde_json::from_slice(&d).ok()).unwrap_or_default()
    }

    fn save(&self) {
        // Encrypted: it holds the Client Secret and the lasting login.
        let result = serde_json::to_vec_pretty(self)
            .map_err(std::io::Error::from)
            .and_then(|json| crate::secret_file::write(&saved_path(), &json));
        if let Err(e) = result {
            warn!("Couldn't save the Discord login: {e}");
        }
    }
}

#[derive(Default)]
struct Inner {
    saved: Saved,
    conn: Option<ipc::Conn>,
    /// The connection is logged in (AUTHENTICATE done).
    authed: bool,
    access: Option<(String, Instant)>,
    guild_names: HashMap<String, String>,
    /// Message from a login that failed on its own thread, shown once.
    login_error: Option<String>,
    agent: Option<ureq::Agent>,
}

enum Fail {
    NotConnected,
    NotRunning,
    Message(String),
}

fn with_state<R>(f: impl FnOnce(&mut Inner) -> R) -> R {
    let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
    let inner = guard.get_or_insert_with(|| Inner { saved: Saved::load(), ..Default::default() });
    f(inner)
}

fn agent(slot: &mut Option<ureq::Agent>) -> ureq::Agent {
    slot.get_or_insert_with(|| ureq::AgentBuilder::new().timeout(TIMEOUT).build()).clone()
}

/// Trade a code or refresh token for tokens. Returns (access, expires in s, refresh).
fn token_request(agent: &ureq::Agent, form: &[(&str, &str)]) -> Result<(String, u64, Option<String>), String> {
    let body: Value = match agent.post(TOKEN_URL).send_form(form) {
        Ok(r) => r.into_json().map_err(|e| e.to_string())?,
        Err(ureq::Error::Status(_, r)) => return Err(api::token_error(&r.into_json().unwrap_or(Value::Null))),
        Err(ureq::Error::Transport(_)) => return Err("Discord not reachable".into()),
    };
    let access = body.get("access_token").and_then(Value::as_str).ok_or("Discord sent no login")?.to_string();
    let expires = body.get("expires_in").and_then(Value::as_u64).unwrap_or(3600);
    let refresh = body.get("refresh_token").and_then(Value::as_str).map(String::from);
    Ok((access, expires, refresh))
}

impl Inner {
    fn setup(&self) -> bool {
        self.saved.client_id.is_some() && self.saved.client_secret.is_some()
    }

    fn drop_conn(&mut self) {
        self.conn = None;
        self.authed = false;
    }

    /// A valid access token, refreshed when (nearly) expired.
    fn access_token(&mut self) -> Result<String, Fail> {
        if let Some((tok, until)) = &self.access {
            if Instant::now() < *until {
                return Ok(tok.clone());
            }
        }
        let (Some(id), Some(secret), Some(refresh)) =
            (self.saved.client_id.clone(), self.saved.client_secret.clone(), self.saved.refresh_token.clone())
        else {
            return Err(Fail::NotConnected);
        };
        let agent = agent(&mut self.agent);
        match token_request(&agent, &[
            ("client_id", &id),
            ("client_secret", &secret),
            ("grant_type", "refresh_token"),
            ("refresh_token", &refresh),
        ]) {
            Ok((access, expires, new_refresh)) => {
                self.access = Some((access.clone(), Instant::now() + Duration::from_secs(expires.saturating_sub(60))));
                if let Some(r) = new_refresh {
                    self.saved.refresh_token = Some(r);
                    self.saved.save();
                }
                Ok(access)
            }
            Err(msg) if msg == "Discord not reachable" => Err(Fail::Message(msg)),
            Err(msg) => {
                warn!("Discord refused the saved login: {msg}");
                self.saved.refresh_token = None;
                self.access = None;
                self.saved.save();
                Err(Fail::NotConnected)
            }
        }
    }

    /// The logged-in connection to the Discord app.
    fn ensure(&mut self) -> Result<(), Fail> {
        if self.saved.refresh_token.is_none() {
            return Err(Fail::NotConnected);
        }
        let client_id = self.saved.client_id.clone().ok_or(Fail::NotConnected)?;
        if self.conn.is_none() {
            let (conn, _) = ipc::Conn::open(&client_id).map_err(|_| Fail::NotRunning)?;
            self.conn = Some(conn);
            self.authed = false;
        }
        if self.authed {
            return Ok(());
        }
        for attempt in 0..2 {
            let token = self.access_token()?;
            let conn = self.conn.as_mut().ok_or(Fail::NotRunning)?;
            match conn.request("AUTHENTICATE", json!({ "access_token": token })) {
                Ok(data) => {
                    let user = api::user_from_auth(&data);
                    if user.is_some() && user != self.saved.user {
                        self.saved.user = user;
                        self.saved.save();
                    }
                    self.authed = true;
                    return Ok(());
                }
                Err(ipc::RpcError::Io) => {
                    self.drop_conn();
                    return Err(Fail::NotRunning);
                }
                // Token not accepted: get a fresh one and try once more.
                Err(ipc::RpcError::Discord { message }) => {
                    self.access = None;
                    if attempt == 1 {
                        return Err(Fail::Message(format!("Discord: {message}")));
                    }
                }
            }
        }
        Err(Fail::NotConnected)
    }

    /// One RPC command on the logged-in connection; reconnects once if the
    /// pipe broke (Discord restarted).
    fn rpc(&mut self, cmd: &str, args: Value) -> Result<Value, Fail> {
        for attempt in 0..2 {
            self.ensure()?;
            let conn = self.conn.as_mut().ok_or(Fail::NotRunning)?;
            match conn.request(cmd, args.clone()) {
                Ok(v) => return Ok(v),
                Err(ipc::RpcError::Io) => {
                    self.drop_conn();
                    if attempt == 1 {
                        return Err(Fail::NotRunning);
                    }
                }
                Err(ipc::RpcError::Discord { message }) => return Err(Fail::Message(format!("Discord: {message}"))),
            }
        }
        Err(Fail::NotRunning)
    }

    /// The voice chat you're in (with its server's name, noted for the
    /// recents) and who is in it.
    fn current_channel(&mut self) -> Result<(Option<DiscordChannel>, Vec<DiscordMember>), Fail> {
        let data = self.rpc("GET_SELECTED_VOICE_CHANNEL", json!({}))?;
        let Some(mut ch) = api::channel_from_json(&data) else { return Ok((None, Vec::new())) };
        if let Some(gid) = ch.guild_id.clone() {
            ch.guild_name = self.guild_name(&gid);
        }
        let remembered = api::remember(&ch, &self.saved.recents, REMEMBER);
        if remembered != self.saved.recents {
            self.saved.recents = remembered;
            self.saved.save();
        }
        Ok((Some(ch), api::members_from_json(&data)))
    }

    fn guild_name(&mut self, guild_id: &str) -> Option<String> {
        if let Some(n) = self.guild_names.get(guild_id) {
            return Some(n.clone());
        }
        let name = self
            .rpc("GET_GUILD", json!({ "guild_id": guild_id, "timeout": 5 }))
            .ok()
            .and_then(|g| g.get("name").and_then(Value::as_str).map(String::from))?;
        self.guild_names.insert(guild_id.to_string(), name.clone());
        Some(name)
    }

    fn state(&mut self, error: Option<String>) -> ServerMessage {
        let mut error = error.or_else(|| self.login_error.take());
        let mut running = false;
        let mut channel = None;
        let mut members = Vec::new();
        let (mut mute, mut deaf) = (None, None);
        if self.setup() && self.saved.refresh_token.is_some() {
            let result = self.current_channel().and_then(|ch| {
                let voice = self.rpc("GET_VOICE_SETTINGS", json!({}))?;
                Ok((ch, api::voice_from_json(&voice)))
            });
            match result {
                Ok(((ch, who), (m, d))) => {
                    running = true;
                    channel = ch;
                    members = who;
                    mute = m;
                    deaf = d;
                }
                Err(Fail::NotRunning) => {}
                Err(Fail::NotConnected) => {}
                Err(Fail::Message(m)) => {
                    running = self.conn.is_some();
                    error.get_or_insert(m);
                }
            }
        } else if self.setup() {
            // Not logged in yet: is the Discord app there to log in with?
            running = self.saved.client_id.as_deref().is_some_and(|id| ipc::Conn::open(id).is_ok());
        }
        ServerMessage::DiscordState {
            setup: self.setup(),
            connected: self.saved.refresh_token.is_some(),
            running,
            authorizing: AUTHORIZING.load(Ordering::Relaxed),
            user: self.saved.user.clone(),
            client_id: self.saved.client_id.clone(),
            redirect_uri: REDIRECT_URI.into(),
            channel,
            members,
            mute,
            deaf,
            recents: self.saved.recents.iter().take(api::SHOWN_RECENTS).cloned().collect(),
            error,
        }
    }

    fn act(&mut self, cmd: &ClientCommand) -> Result<(), Fail> {
        match cmd {
            ClientCommand::DiscordMute { on } => {
                self.rpc("SET_VOICE_SETTINGS", json!({ "mute": on }))?;
            }
            ClientCommand::DiscordDeafen { on } => {
                self.rpc("SET_VOICE_SETTINGS", json!({ "deaf": on }))?;
            }
            ClientCommand::DiscordJoin { channel_id } => {
                self.rpc("SELECT_VOICE_CHANNEL", json!({ "channel_id": channel_id, "force": true, "timeout": 10 }))?;
            }
            ClientCommand::DiscordLeave => {
                self.rpc("SELECT_VOICE_CHANNEL", json!({ "channel_id": null }))?;
            }
            _ => {}
        }
        Ok(())
    }
}

fn fail_message(f: Fail) -> String {
    match f {
        Fail::NotConnected => "Discord isn't connected: see Settings → Discord".into(),
        Fail::NotRunning => "Discord isn't running on the PC".into(),
        Fail::Message(m) => m,
    }
}

/// Handle a `discord_*` command (blocking: call from `spawn_blocking`).
pub fn handle(cmd: ClientCommand) -> ServerMessage {
    if matches!(cmd, ClientCommand::DiscordConnect) {
        return connect();
    }
    with_state(|s| match &cmd {
        ClientCommand::DiscordGet => s.state(None),
        ClientCommand::DiscordSetup { client_id, client_secret } => {
            let id = client_id.trim().to_string();
            let secret = client_secret.trim().to_string();
            if s.saved.client_id.as_deref() != Some(id.as_str()) {
                // Another Discord app: the old login doesn't belong to it.
                s.saved = Saved::default();
                s.access = None;
                s.drop_conn();
            }
            s.saved.client_id = (!id.is_empty()).then_some(id);
            if !secret.is_empty() {
                s.saved.client_secret = Some(secret);
            }
            s.saved.save();
            s.state(None)
        }
        ClientCommand::DiscordDisconnect => {
            s.saved.refresh_token = None;
            s.saved.user = None;
            // The next login may be another account.
            s.saved.recents.clear();
            s.access = None;
            s.drop_conn();
            s.saved.save();
            s.state(None)
        }
        _ => {
            let error = s.act(&cmd).err().map(fail_message);
            s.state(error)
        }
    })
}

/// Start the login: Discord shows "Authorize" in its app. It waits for the
/// click, so it runs on its own thread and pipe connection.
fn connect() -> ServerMessage {
    let creds = with_state(|s| s.saved.client_id.clone().zip(s.saved.client_secret.clone()));
    let Some((client_id, secret)) = creds else {
        return with_state(|s| s.state(Some("Save the Client ID and Client Secret first".into())));
    };
    if !AUTHORIZING.swap(true, Ordering::SeqCst) {
        std::thread::spawn(move || {
            let result = authorize(&client_id, &secret);
            with_state(|s| match result {
                Ok((access, expires, refresh)) => {
                    s.saved.refresh_token = Some(refresh);
                    s.access = Some((access, Instant::now() + Duration::from_secs(expires.saturating_sub(60))));
                    s.drop_conn();
                    s.saved.save();
                    info!("Discord connected");
                }
                Err(e) => {
                    warn!("Discord login failed: {e}");
                    s.login_error = Some(e);
                }
            });
            AUTHORIZING.store(false, Ordering::SeqCst);
        });
    }
    with_state(|s| s.state(None))
}

fn authorize(client_id: &str, secret: &str) -> Result<(String, u64, String), String> {
    let (mut conn, _) = ipc::Conn::open(client_id).map_err(|_| "Discord isn't running on the PC".to_string())?;
    let data = conn
        .request("AUTHORIZE", json!({ "client_id": client_id, "scopes": SCOPES }))
        .map_err(|e| match e {
            ipc::RpcError::Discord { message } => format!("Discord: {message}"),
            ipc::RpcError::Io => "Discord closed the connection".to_string(),
        })?;
    let code = data.get("code").and_then(Value::as_str).ok_or("Discord sent no code")?;
    let agent = ureq::AgentBuilder::new().timeout(TIMEOUT).build();
    let (access, expires, refresh) = token_request(&agent, &[
        ("client_id", client_id),
        ("client_secret", secret),
        ("grant_type", "authorization_code"),
        ("code", code),
        ("redirect_uri", REDIRECT_URI),
    ])?;
    Ok((access, expires, refresh.ok_or("Discord sent no lasting login")?))
}

/// Note the voice chat you're in every few seconds, for the recents. Quiet
/// when Discord isn't running or you aren't logged in.
pub fn start_watch() {
    std::thread::Builder::new()
        .name("discord-watch".into())
        .spawn(|| loop {
            std::thread::sleep(WATCH_EVERY);
            with_state(|s| {
                if s.setup() && s.saved.refresh_token.is_some() && !AUTHORIZING.load(Ordering::Relaxed) {
                    let _ = s.current_channel();
                }
            });
        })
        .ok();
}
