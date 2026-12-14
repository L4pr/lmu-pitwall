//! Spotify login: Authorization Code with PKCE (no client secret), and the
//! saved login in `%APPDATA%\LMUPitwall\spotify.json`.

use std::path::PathBuf;

use base64::Engine;
use rand::Rng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::protocol::messages::SpotifyPlaylist;

pub const AUTHORIZE_URL: &str = "https://accounts.spotify.com/authorize";
pub const TOKEN_URL: &str = "https://accounts.spotify.com/api/token";

pub const SCOPES: &str = "user-read-playback-state user-modify-playback-state \
user-read-currently-playing user-read-recently-played playlist-read-private \
playlist-read-collaborative";

/// What survives a restart of the bridge.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Saved {
    pub client_id: Option<String>,
    pub refresh_token: Option<String>,
    pub user: Option<String>,
    /// Recents seen before, newest first: they fill the tiles when Spotify's
    /// last 50 songs come from only a few playlists.
    pub recents: Vec<SpotifyPlaylist>,
}

fn saved_path() -> PathBuf {
    let base = std::env::var("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    base.join("LMUPitwall").join("spotify.json")
}

impl Saved {
    pub fn load() -> Self {
        std::fs::read(saved_path())
            .ok()
            .and_then(|d| serde_json::from_slice(&d).ok())
            .unwrap_or_default()
    }

    pub fn save(&self) -> std::io::Result<()> {
        let path = saved_path();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(self)?)?;
        std::fs::rename(&tmp, &path)
    }
}

/// A random string of `len` characters from the PKCE alphabet.
pub fn random_string(len: usize) -> String {
    rand::thread_rng()
        .sample_iter(&rand::distributions::Alphanumeric)
        .take(len)
        .map(char::from)
        .collect()
}

/// PKCE `S256` challenge for a verifier (RFC 7636).
pub fn challenge(verifier: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// The Spotify login page to open in the browser.
pub fn authorize_url(client_id: &str, redirect_uri: &str, verifier: &str, state: &str) -> String {
    format!(
        "{AUTHORIZE_URL}?client_id={}&response_type=code&redirect_uri={}&code_challenge_method=S256&code_challenge={}&state={}&scope={}",
        enc(client_id),
        enc(redirect_uri),
        challenge(verifier),
        enc(state),
        enc(SCOPES),
    )
}

/// Percent-encode everything but the unreserved characters.
pub fn enc(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Decode a query-string value (`+` is a space).
pub fn dec(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
                match hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                    Some(v) => {
                        out.push(v);
                        i += 2;
                    }
                    None => out.push(b'%'),
                }
            }
            b => out.push(b),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// One value from a query string.
pub fn query_param(query: &str, key: &str) -> Option<String> {
    query
        .split('&')
        .filter_map(|kv| kv.split_once('='))
        .find(|(k, _)| *k == key)
        .map(|(_, v)| dec(v))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_challenge_matches_rfc7636_example() {
        assert_eq!(
            challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn authorize_url_contains_encoded_redirect_and_scopes() {
        let url = authorize_url("abc", "http://127.0.0.1:9000/spotify/callback", "v", "s1");
        assert!(url.starts_with("https://accounts.spotify.com/authorize?client_id=abc&"));
        assert!(url.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A9000%2Fspotify%2Fcallback"));
        assert!(url.contains("scope=user-read-playback-state%20user-modify-playback-state"));
        assert!(url.contains("&state=s1&"));
    }

    #[test]
    fn query_values_are_decoded() {
        let q = "code=AQ%2Bx_y&state=abc&error=access+denied";
        assert_eq!(query_param(q, "code").as_deref(), Some("AQ+x_y"));
        assert_eq!(query_param(q, "error").as_deref(), Some("access denied"));
        assert_eq!(query_param(q, "missing"), None);
        assert_eq!(dec("50%"), "50%");
    }

    #[test]
    fn random_strings_have_the_length_asked() {
        assert_eq!(random_string(64).len(), 64);
        assert_ne!(random_string(16), random_string(16));
    }
}
