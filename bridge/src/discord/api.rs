//! Reading Discord RPC answers. Pure functions, testable without Discord.

use serde_json::Value;

use crate::protocol::messages::DiscordChannel;

/// Voice chat tiles on the Discord screen.
pub const SHOWN_RECENTS: usize = 8;

/// The voice chat from `GET_SELECTED_VOICE_CHANNEL` (null when not in one).
pub fn channel_from_json(v: &Value) -> Option<DiscordChannel> {
    if v.is_null() {
        return None;
    }
    Some(DiscordChannel {
        id: v.get("id")?.as_str()?.to_string(),
        name: v.get("name").and_then(Value::as_str).unwrap_or("").to_string(),
        guild_id: v.get("guild_id").and_then(Value::as_str).map(String::from),
        guild_name: None,
    })
}

/// `(mute, deaf)` from `GET_VOICE_SETTINGS`.
pub fn voice_from_json(v: &Value) -> (Option<bool>, Option<bool>) {
    (v.get("mute").and_then(Value::as_bool), v.get("deaf").and_then(Value::as_bool))
}

/// Your name from `AUTHENTICATE`'s answer: display name, else username.
pub fn user_from_auth(v: &Value) -> Option<String> {
    let user = v.get("user")?;
    user.get("global_name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .or_else(|| user.get("username").and_then(Value::as_str))
        .map(String::from)
}

/// Put the voice chat you're in at the front of the remembered ones (once),
/// at most `keep`.
pub fn remember(now: &DiscordChannel, known: &[DiscordChannel], keep: usize) -> Vec<DiscordChannel> {
    let mut out = vec![now.clone()];
    out.extend(known.iter().filter(|c| c.id != now.id).cloned());
    out.truncate(keep);
    out
}

/// A short, readable message from a token answer's error.
pub fn token_error(body: &Value) -> String {
    match body.get("error").and_then(Value::as_str) {
        Some("invalid_client") => "Discord refused the Client ID or Client Secret".into(),
        Some("invalid_grant") => "Discord's login expired: press Connect again".into(),
        Some("invalid_request") => {
            let d = body.get("error_description").and_then(Value::as_str).unwrap_or("");
            if d.contains("redirect") {
                "Add http://127.0.0.1 as Redirect in your Discord app (OAuth2)".into()
            } else {
                format!("Discord refused the login: {d}")
            }
        }
        Some(e) => format!("Discord refused the login: {e}"),
        None => "Discord refused the login".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ch(id: &str) -> DiscordChannel {
        DiscordChannel { id: id.into(), name: id.into(), ..Default::default() }
    }

    #[test]
    fn channel_in_a_server_and_in_a_call() {
        let c = channel_from_json(&json!({ "id": "1", "name": "Racing", "guild_id": "9", "type": 2 })).unwrap();
        assert_eq!(c, DiscordChannel { id: "1".into(), name: "Racing".into(), guild_id: Some("9".into()), guild_name: None });
        let dm = channel_from_json(&json!({ "id": "2", "name": "", "guild_id": null, "type": 1 })).unwrap();
        assert_eq!(dm.guild_id, None);
        assert_eq!(channel_from_json(&Value::Null), None);
    }

    #[test]
    fn voice_settings_and_user() {
        assert_eq!(voice_from_json(&json!({ "mute": true, "deaf": false })), (Some(true), Some(false)));
        assert_eq!(voice_from_json(&json!({})), (None, None));
        assert_eq!(user_from_auth(&json!({ "user": { "username": "racer", "global_name": "Racer" } })).as_deref(), Some("Racer"));
        assert_eq!(user_from_auth(&json!({ "user": { "username": "racer", "global_name": null } })).as_deref(), Some("racer"));
    }

    #[test]
    fn remembered_voice_chats_newest_first_once() {
        let known = vec![ch("a"), ch("b"), ch("c")];
        let ids = |v: Vec<DiscordChannel>| v.into_iter().map(|c| c.id).collect::<Vec<_>>();
        assert_eq!(ids(remember(&ch("b"), &known, 20)), vec!["b", "a", "c"]);
        assert_eq!(ids(remember(&ch("d"), &known, 3)), vec!["d", "a", "b"]);
    }

    #[test]
    fn token_errors_read_well() {
        assert_eq!(token_error(&json!({ "error": "invalid_client" })), "Discord refused the Client ID or Client Secret");
        assert!(token_error(&json!({ "error": "invalid_request", "error_description": "Invalid \"redirect_uri\" in request." }))
            .starts_with("Add http://127.0.0.1"));
    }
}
