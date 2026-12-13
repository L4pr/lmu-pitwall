//! Reading Spotify Web API answers. Pure functions, so they can be tested
//! without Spotify.

use serde_json::Value;

use crate::protocol::messages::{SpotifyNow, SpotifyPlaylist};

/// Playlist tiles on the music screen.
pub const MAX_PLAYLISTS: usize = 8;

/// The image closest to `want` pixels wide from a Spotify `images` array.
pub fn pick_image(images: &Value, want: u64) -> Option<String> {
    images
        .as_array()?
        .iter()
        .filter_map(|i| Some((i.get("url")?.as_str()?, i.get("width").and_then(Value::as_u64).unwrap_or(want))))
        .min_by_key(|(_, w)| w.abs_diff(want))
        .map(|(u, _)| u.to_string())
}

/// What's playing, from `GET /me/player`. None when nothing is loaded.
pub fn now_playing(player: &Value) -> Option<SpotifyNow> {
    let item = player.get("item").filter(|i| !i.is_null())?;
    let title = item.get("name")?.as_str()?.to_string();
    let is_episode = item.get("type").and_then(Value::as_str) == Some("episode");
    let artist = if is_episode {
        item.pointer("/show/name").and_then(Value::as_str).unwrap_or("").to_string()
    } else {
        item.get("artists")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|x| x.get("name")?.as_str()).collect::<Vec<_>>().join(", "))
            .unwrap_or_default()
    };
    let images = if is_episode { item.get("images") } else { item.pointer("/album/images") };
    Some(SpotifyNow {
        title,
        artist,
        cover: images.and_then(|i| pick_image(i, 300)),
        context_name: None,
        is_playing: player.get("is_playing").and_then(Value::as_bool).unwrap_or(false),
    })
}

/// The playlist URI the player plays from, if it plays from a playlist.
pub fn context_playlist_uri(player: &Value) -> Option<String> {
    let ctx = player.get("context").filter(|c| !c.is_null())?;
    (ctx.get("type")?.as_str()? == "playlist").then(|| ctx.get("uri")?.as_str().map(String::from))?
}

/// Volume of the active device, from `GET /me/player`.
pub fn player_volume(player: &Value) -> Option<u8> {
    player.pointer("/device/volume_percent").and_then(Value::as_u64).map(|v| v.min(100) as u8)
}

/// The Spotify app on this PC, from `GET /me/player/devices`: the device named
/// like the computer, else the first computer, else none. Returns its id and
/// volume.
pub fn pick_device(devices: &Value, host: &str) -> Option<(String, Option<u8>)> {
    let list = devices.get("devices")?.as_array()?;
    let is_pc = |d: &&Value| d.get("type").and_then(Value::as_str).is_some_and(|t| t.eq_ignore_ascii_case("computer"));
    let named = |d: &&Value| d.get("name").and_then(Value::as_str).is_some_and(|n| n.eq_ignore_ascii_case(host));
    let dev = list.iter().filter(is_pc).find(named).or_else(|| list.iter().find(is_pc))?;
    Some((
        dev.get("id")?.as_str()?.to_string(),
        dev.get("volume_percent").and_then(Value::as_u64).map(|v| v.min(100) as u8),
    ))
}

/// Playlist URIs from `GET /me/player/recently-played`, newest first, once each.
pub fn recent_playlist_uris(recent: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for item in recent.get("items").and_then(Value::as_array).into_iter().flatten() {
        let Some(ctx) = item.get("context").filter(|c| !c.is_null()) else { continue };
        if ctx.get("type").and_then(Value::as_str) != Some("playlist") {
            continue;
        }
        if let Some(uri) = ctx.get("uri").and_then(Value::as_str) {
            if !out.iter().any(|u| u == uri) {
                out.push(uri.to_string());
            }
        }
    }
    out
}

/// A playlist object (`GET /playlists/{id}` or an item of `GET /me/playlists`).
pub fn playlist_from_json(v: &Value) -> Option<SpotifyPlaylist> {
    Some(SpotifyPlaylist {
        uri: v.get("uri")?.as_str()?.to_string(),
        name: v.get("name")?.as_str()?.to_string(),
        cover: v.get("images").and_then(|i| pick_image(i, 300)),
    })
}

/// Recent playlists first, then saved ones not already in, up to [`MAX_PLAYLISTS`].
pub fn merge_playlists(recent: Vec<SpotifyPlaylist>, saved: Vec<SpotifyPlaylist>) -> Vec<SpotifyPlaylist> {
    let mut out: Vec<SpotifyPlaylist> = Vec::new();
    for p in recent.into_iter().chain(saved) {
        if out.len() >= MAX_PLAYLISTS {
            break;
        }
        if !out.iter().any(|q| q.uri == p.uri) {
            out.push(p);
        }
    }
    out
}

/// `spotify:playlist:ID` → `ID`.
pub fn playlist_id(uri: &str) -> Option<&str> {
    uri.strip_prefix("spotify:playlist:").filter(|id| !id.is_empty())
}

/// A short, readable message from a Spotify error answer.
pub fn error_message(status: u16, body: &Value) -> String {
    let reason = body.pointer("/error/reason").and_then(Value::as_str).unwrap_or("");
    let msg = body.pointer("/error/message").and_then(Value::as_str).unwrap_or("");
    match (status, reason) {
        (_, "PREMIUM_REQUIRED") => "Spotify Premium is needed for this".into(),
        (_, "NO_ACTIVE_DEVICE") | (404, _) => "Spotify isn't open on the PC".into(),
        (403, _) if msg.is_empty() => "Spotify refused this".into(),
        _ if !msg.is_empty() => format!("Spotify: {msg}"),
        _ => format!("Spotify error {status}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn pl(uri: &str) -> SpotifyPlaylist {
        SpotifyPlaylist { uri: uri.into(), name: uri.into(), cover: None }
    }

    #[test]
    fn recent_playlists_dedups_newest_first_and_skips_non_playlists() {
        let recent = json!({ "items": [
            { "context": { "type": "playlist", "uri": "spotify:playlist:A" } },
            { "context": { "type": "album", "uri": "spotify:album:X" } },
            { "context": null },
            { "context": { "type": "playlist", "uri": "spotify:playlist:B" } },
            { "context": { "type": "playlist", "uri": "spotify:playlist:A" } },
        ]});
        assert_eq!(recent_playlist_uris(&recent), vec!["spotify:playlist:A", "spotify:playlist:B"]);
    }

    #[test]
    fn now_playing_from_player_json() {
        let player = json!({
            "is_playing": true,
            "device": { "volume_percent": 64 },
            "context": { "type": "playlist", "uri": "spotify:playlist:A" },
            "item": { "type": "track", "name": "Song", "artists": [{ "name": "One" }, { "name": "Two" }],
                "album": { "images": [
                    { "url": "big", "width": 640 }, { "url": "mid", "width": 300 }, { "url": "small", "width": 64 } ] } }
        });
        let now = now_playing(&player).unwrap();
        assert_eq!(now.title, "Song");
        assert_eq!(now.artist, "One, Two");
        assert_eq!(now.cover.as_deref(), Some("mid"));
        assert!(now.is_playing);
        assert_eq!(player_volume(&player), Some(64));
        assert_eq!(context_playlist_uri(&player).as_deref(), Some("spotify:playlist:A"));
        assert_eq!(now_playing(&json!({ "is_playing": false, "item": null })), None);
    }

    #[test]
    fn podcast_episode_shows_the_show() {
        let player = json!({ "is_playing": false, "context": { "type": "show", "uri": "x" },
            "item": { "type": "episode", "name": "Ep 1", "show": { "name": "The Show" }, "images": [] } });
        let now = now_playing(&player).unwrap();
        assert_eq!(now.artist, "The Show");
        assert_eq!(context_playlist_uri(&player), None);
    }

    #[test]
    fn device_named_like_the_pc_wins() {
        let devices = json!({ "devices": [
            { "id": "phone", "type": "Smartphone", "name": "Phone" },
            { "id": "laptop", "type": "Computer", "name": "LAPTOP", "volume_percent": 20 },
            { "id": "pc", "type": "Computer", "name": "GAMING-PC", "volume_percent": 80 },
        ]});
        assert_eq!(pick_device(&devices, "gaming-pc"), Some(("pc".into(), Some(80))));
        assert_eq!(pick_device(&devices, "other"), Some(("laptop".into(), Some(20))));
        assert_eq!(pick_device(&json!({ "devices": [{ "id": "p", "type": "Smartphone", "name": "P" }] }), "x"), None);
    }

    #[test]
    fn merge_keeps_recent_first_and_caps_at_eight() {
        let saved: Vec<_> = (0..10).map(|i| pl(&format!("s{i}"))).collect();
        let merged = merge_playlists(vec![pl("r1"), pl("s3")], saved);
        assert_eq!(merged.len(), MAX_PLAYLISTS);
        assert_eq!(merged[0].uri, "r1");
        assert_eq!(merged[1].uri, "s3");
        assert_eq!(merged.iter().filter(|p| p.uri == "s3").count(), 1);
    }

    #[test]
    fn errors_read_well() {
        assert_eq!(error_message(403, &json!({ "error": { "status": 403, "message": "x", "reason": "PREMIUM_REQUIRED" } })),
            "Spotify Premium is needed for this");
        assert_eq!(error_message(404, &json!({})), "Spotify isn't open on the PC");
        assert_eq!(playlist_id("spotify:playlist:abc"), Some("abc"));
        assert_eq!(playlist_id("spotify:album:abc"), None);
    }
}
