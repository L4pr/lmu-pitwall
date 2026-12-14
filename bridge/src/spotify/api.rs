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
        device: player_device(player).map(|(_, name)| name),
        // Filled in by the caller, which knows the PC's device.
        on_pc: false,
    })
}

/// Id and name of the device the player is on, from `GET /me/player`.
pub fn player_device(player: &Value) -> Option<(String, String)> {
    let dev = player.get("device").filter(|d| !d.is_null())?;
    Some((
        dev.get("id")?.as_str()?.to_string(),
        dev.get("name").and_then(Value::as_str).unwrap_or("another device").to_string(),
    ))
}

/// The URI the player plays from (a playlist, album, artist, Liked Songs…).
pub fn context_uri(player: &Value) -> Option<String> {
    let ctx = player.get("context").filter(|c| !c.is_null())?;
    ctx.get("uri")?.as_str().map(String::from)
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

/// What you played from, from `GET /me/player/recently-played` (your last 50
/// songs): playlists, albums, artists and Liked Songs, newest first, once each.
/// The closest the Web API gets to the Recents on Spotify's home page, which
/// it doesn't offer itself.
pub fn recent_contexts(recent: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for item in recent.get("items").and_then(Value::as_array).into_iter().flatten() {
        let Some(ctx) = item.get("context").filter(|c| !c.is_null()) else { continue };
        let Some(uri) = ctx.get("uri").and_then(Value::as_str) else { continue };
        if context_kind(uri).is_none() {
            continue;
        }
        if !out.iter().any(|u| u == uri) {
            out.push(uri.to_string());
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

/// Remembered recents: the fresh ones from Spotify first (newest first), then
/// those seen before that aren't among them, at most `keep`.
pub fn remember(fresh: &[SpotifyPlaylist], known: &[SpotifyPlaylist], keep: usize) -> Vec<SpotifyPlaylist> {
    let mut out: Vec<SpotifyPlaylist> = Vec::new();
    for p in fresh.iter().chain(known) {
        if out.len() >= keep {
            break;
        }
        if !out.iter().any(|q| q.uri == p.uri) {
            out.push(p.clone());
        }
    }
    out
}

/// A playlist from Spotify's public embed info (`open.spotify.com/oembed`),
/// for Spotify's own playlists (Daily Mix, Discover Weekly…), which the Web
/// API doesn't let new apps read.
pub fn playlist_from_oembed(uri: &str, v: &Value) -> Option<SpotifyPlaylist> {
    Some(SpotifyPlaylist {
        uri: uri.to_string(),
        name: v.get("title")?.as_str().filter(|t| !t.is_empty())?.to_string(),
        cover: v.get("thumbnail_url").and_then(Value::as_str).map(String::from),
    })
}


/// What a context URI is, with its id: `spotify:album:ID` → `(Album, ID)`.
/// Liked Songs is `spotify:user:NAME:collection`. Anything else is None.
pub fn context_kind(uri: &str) -> Option<(Kind, &str)> {
    let parts: Vec<&str> = uri.split(':').collect();
    match parts.as_slice() {
        ["spotify", "playlist", id] if !id.is_empty() => Some((Kind::Playlist, id)),
        ["spotify", "album", id] if !id.is_empty() => Some((Kind::Album, id)),
        ["spotify", "artist", id] if !id.is_empty() => Some((Kind::Artist, id)),
        ["spotify", "user", _, "collection"] => Some((Kind::LikedSongs, "")),
        _ => None,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Playlist,
    Album,
    Artist,
    LikedSongs,
}

impl Kind {
    /// The path on open.spotify.com, for the embed info.
    pub fn web_path(self) -> &'static str {
        match self {
            Kind::Playlist => "playlist",
            Kind::Album => "album",
            Kind::Artist => "artist",
            Kind::LikedSongs => "collection",
        }
    }
}

/// The Liked Songs tile (Spotify gives it no name or picture through the API).
pub fn liked_songs(uri: &str) -> SpotifyPlaylist {
    SpotifyPlaylist { uri: uri.to_string(), name: "Liked Songs".into(), cover: None }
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


    #[test]
    fn recents_keep_playlists_albums_artists_and_liked_songs_newest_first() {
        let recent = json!({ "items": [
            { "context": { "type": "playlist", "uri": "spotify:playlist:A" } },
            { "context": { "type": "album", "uri": "spotify:album:X" } },
            { "context": null },
            { "context": { "type": "show", "uri": "spotify:show:P" } },
            { "context": { "type": "collection", "uri": "spotify:user:me:collection" } },
            { "context": { "type": "artist", "uri": "spotify:artist:R" } },
            { "context": { "type": "playlist", "uri": "spotify:playlist:A" } },
        ]});
        assert_eq!(recent_contexts(&recent), vec![
            "spotify:playlist:A", "spotify:album:X", "spotify:user:me:collection", "spotify:artist:R",
        ]);
    }

    #[test]
    fn context_kinds() {
        assert_eq!(context_kind("spotify:playlist:abc"), Some((Kind::Playlist, "abc")));
        assert_eq!(context_kind("spotify:album:abc"), Some((Kind::Album, "abc")));
        assert_eq!(context_kind("spotify:artist:abc"), Some((Kind::Artist, "abc")));
        assert_eq!(context_kind("spotify:user:me:collection"), Some((Kind::LikedSongs, "")));
        assert_eq!(context_kind("spotify:show:abc"), None);
        assert_eq!(context_kind("spotify:playlist:"), None);
        assert_eq!(liked_songs("spotify:user:me:collection").name, "Liked Songs");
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
        assert_eq!(context_uri(&player).as_deref(), Some("spotify:playlist:A"));
        assert_eq!(now_playing(&json!({ "is_playing": false, "item": null })), None);
        assert_eq!(now.device, None);
    }

    #[test]
    fn device_of_the_player() {
        let player = json!({ "is_playing": true, "device": { "id": "phone1", "name": "iPhone" },
            "item": { "type": "track", "name": "S", "artists": [] } });
        assert_eq!(player_device(&player), Some(("phone1".into(), "iPhone".into())));
        assert_eq!(now_playing(&player).unwrap().device.as_deref(), Some("iPhone"));
        assert_eq!(player_device(&json!({ "device": null })), None);
    }

    #[test]
    fn podcast_episode_shows_the_show() {
        let player = json!({ "is_playing": false, "context": { "type": "show", "uri": "x" },
            "item": { "type": "episode", "name": "Ep 1", "show": { "name": "The Show" }, "images": [] } });
        let now = now_playing(&player).unwrap();
        assert_eq!(now.artist, "The Show");
        assert_eq!(context_uri(&player).as_deref(), Some("x"));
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
    fn spotify_made_playlist_from_embed_info() {
        let v = json!({ "title": "Daily Mix 1", "thumbnail_url": "https://img/x.jpg", "type": "rich" });
        let p = playlist_from_oembed("spotify:playlist:37i9", &v).unwrap();
        assert_eq!(p, SpotifyPlaylist { uri: "spotify:playlist:37i9".into(), name: "Daily Mix 1".into(), cover: Some("https://img/x.jpg".into()) });
        assert_eq!(playlist_from_oembed("u", &json!({ "title": "" })), None);
        assert_eq!(playlist_from_oembed("u", &json!({})), None);
    }

    #[test]
    fn remembered_recents_fill_up_behind_the_fresh_ones() {
        let pl = |u: &str| SpotifyPlaylist { uri: u.into(), name: u.into(), cover: None };
        let known = vec![pl("old1"), pl("b"), pl("old2"), pl("old3")];
        let uris = |v: Vec<SpotifyPlaylist>| v.into_iter().map(|p| p.uri).collect::<Vec<_>>();
        // Played again recently: moves to the front, no doubles.
        assert_eq!(uris(remember(&[pl("a"), pl("b")], &known, 5)), vec!["a", "b", "old1", "old2", "old3"]);
        // Capped.
        assert_eq!(uris(remember(&[pl("a")], &known, 3)), vec!["a", "old1", "b"]);
        // Nothing fresh (Spotify unreachable or empty history): the remembered ones stay.
        assert_eq!(uris(remember(&[], &known, 8)), vec!["old1", "b", "old2", "old3"]);
    }

    #[test]
    fn errors_read_well() {
        assert_eq!(error_message(403, &json!({ "error": { "status": 403, "message": "x", "reason": "PREMIUM_REQUIRED" } })),
            "Spotify Premium is needed for this");
        assert_eq!(error_message(404, &json!({})), "Spotify isn't open on the PC");
    }
}
