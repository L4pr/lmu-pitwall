//! Per-app volume on the PC (what the Windows volume mixer shows) for Le Mans
//! Ultimate, Discord and Spotify. An app only shows up once it has made
//! sound since it started: before that Windows has no volume for it.
//! Also which sound devices are the PC's defaults (see sound_devices.rs).
//! Blocking calls: run from `spawn_blocking`.

use crate::protocol::messages::{ClientCommand, MixerApp, ServerMessage};
use crate::protocol::messages::SoundDefaults;
use crate::sound_devices;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum App {
    Lmu,
    Discord,
    Spotify,
}

impl App {
    /// Every app, in the order the mixer lists them.
    const ALL: [App; 3] = [App::Lmu, App::Discord, App::Spotify];

    pub fn key(self) -> &'static str {
        match self {
            App::Lmu => "lmu",
            App::Discord => "discord",
            App::Spotify => "spotify",
        }
    }

    fn label(self) -> &'static str {
        match self {
            App::Lmu => "Le Mans Ultimate",
            App::Discord => "Discord",
            App::Spotify => "Spotify",
        }
    }

    fn from_key(key: &str) -> Option<App> {
        App::ALL.into_iter().find(|a| a.key() == key)
    }

    /// Which app a program file belongs to (`Discord.exe`, `Spotify.exe`, …).
    pub fn from_exe(file_name: &str) -> Option<App> {
        let n = file_name.to_ascii_lowercase();
        let n = n.strip_suffix(".exe").unwrap_or(&n);
        match n {
            "le mans ultimate" | "lmu" => Some(App::Lmu),
            "discord" | "discordptb" | "discordcanary" => Some(App::Discord),
            "spotify" => Some(App::Spotify),
            _ => None,
        }
    }
}

/// One app's sound outlet: `(app, volume 0..1, playing sound now)`. An app can
/// have several (Discord has a few, one per sound device).
pub type Session = (App, f32, bool);

/// One row per app, in a fixed order. The volume is the one of an outlet that
/// is making sound now, else the loudest.
pub fn summarize(sessions: &[Session]) -> Vec<MixerApp> {
    let mut out = Vec::new();
    for app in App::ALL {
        let mine: Vec<&Session> = sessions.iter().filter(|s| s.0 == app).collect();
        if mine.is_empty() {
            continue;
        }
        let vol = mine
            .iter()
            .find(|s| s.2)
            .map(|s| s.1)
            .unwrap_or_else(|| mine.iter().map(|s| s.1).fold(0.0, f32::max));
        out.push(MixerApp { app: app.key().into(), name: app.label().into(), volume: (vol * 100.0).round() as u8 });
    }
    out
}

/// Handle a `mixer_*` command.
pub fn handle(cmd: ClientCommand) -> ServerMessage {
    let mut error = None;
    match &cmd {
        ClientCommand::MixerVolume { app, percent } => match App::from_key(app) {
            Some(a) => {
                if let Err(e) = sys::set_volume(a, f32::from((*percent).min(100)) / 100.0) {
                    error = Some(format!("Couldn't set the volume: {e}"));
                }
            }
            None => error = Some(format!("Unknown app {app}")),
        },
        ClientCommand::MixerOutput { main, comms } => error = sound_devices::set_output(main, comms).err(),
        ClientCommand::MixerMic { id } => error = sound_devices::set_mic(id).err(),
        ClientCommand::MixerSwitchesSet { switches } => {
            if let Err(e) = sound_devices::save_switches(switches) {
                error = Some(format!("Couldn't save the sound switches: {e}"));
            }
        }
        _ => {}
    }
    let apps = match sys::sessions() {
        Ok(s) => summarize(&s),
        Err(e) => {
            error.get_or_insert(format!("Couldn't read the volume mixer: {e}"));
            Vec::new()
        }
    };
    let (devices, defaults) = match sound_devices::current() {
        Ok(now) => now,
        Err(e) => {
            error.get_or_insert(format!("Couldn't read the sound devices: {e}"));
            (Vec::new(), SoundDefaults::default())
        }
    };
    ServerMessage::MixerState { apps, error, devices, defaults, switches: sound_devices::load_switches() }
}

#[cfg(windows)]
mod sys {
    use std::collections::HashMap;

    use windows::core::{Interface, PWSTR};
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::Media::Audio::{
        eRender, AudioSessionStateActive, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator,
        ISimpleAudioVolume, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED};
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    use super::{App, Session};

    /// COM for the length of one call on this (thread-pool) thread.
    struct Com(bool);
    impl Com {
        fn init() -> Com {
            // SAFETY: plain COM start; balanced in Drop only when it succeeded.
            Com(unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok())
        }
    }
    impl Drop for Com {
        fn drop(&mut self) {
            if self.0 {
                // SAFETY: matches the successful CoInitializeEx above.
                unsafe { CoUninitialize() };
            }
        }
    }

    fn exe_name(pid: u32) -> Option<String> {
        // SAFETY: the handle is closed below; the buffer outlives the call.
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
            let _ = CloseHandle(h);
            if !ok {
                return None;
            }
            let path = String::from_utf16_lossy(&buf[..len as usize]);
            path.rsplit(['\\', '/']).next().map(String::from)
        }
    }

    /// Every sound outlet of the three apps, on every playback device.
    fn each(mut f: impl FnMut(App, &ISimpleAudioVolume, bool)) -> windows::core::Result<()> {
        let _com = Com::init();
        let mut names: HashMap<u32, Option<App>> = HashMap::new();
        // SAFETY: COM calls on interfaces windows-rs owns and releases.
        unsafe {
            let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let list = devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
            for d in 0..list.GetCount()? {
                let Ok(device) = list.Item(d) else { continue };
                let Ok(manager) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else { continue };
                let Ok(sessions) = manager.GetSessionEnumerator() else { continue };
                for i in 0..sessions.GetCount()? {
                    let Ok(control) = sessions.GetSession(i) else { continue };
                    let Ok(control2) = control.cast::<IAudioSessionControl2>() else { continue };
                    let Ok(pid) = control2.GetProcessId() else { continue };
                    if pid == 0 {
                        continue;
                    }
                    let app = *names.entry(pid).or_insert_with(|| exe_name(pid).as_deref().and_then(App::from_exe));
                    let Some(app) = app else { continue };
                    let Ok(volume) = control.cast::<ISimpleAudioVolume>() else { continue };
                    let active = control.GetState().map(|s| s == AudioSessionStateActive).unwrap_or(false);
                    f(app, &volume, active);
                }
            }
        }
        Ok(())
    }

    pub fn sessions() -> windows::core::Result<Vec<Session>> {
        let mut out = Vec::new();
        each(|app, vol, active| {
            // SAFETY: a live interface handed out by `each`.
            if let Ok(v) = unsafe { vol.GetMasterVolume() } {
                out.push((app, v, active));
            }
        })?;
        Ok(out)
    }

    /// Set every outlet of the app, so it's the same on every device.
    pub fn set_volume(target: App, level: f32) -> windows::core::Result<()> {
        let mut result = Ok(());
        each(|app, vol, _| {
            if app == target {
                // SAFETY: as above; no event context.
                if let Err(e) = unsafe { vol.SetMasterVolume(level, std::ptr::null()) } {
                    result = Err(e);
                }
            }
        })?;
        result
    }
}

/// Elsewhere (development only) there is no mixer.
#[cfg(not(windows))]
mod sys {
    use super::{App, Session};

    pub fn sessions() -> Result<Vec<Session>, String> {
        Ok(Vec::new())
    }

    pub fn set_volume(_: App, _: f32) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Reads (never changes) this PC's mixer: `cargo test live_mixer -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn live_mixer() {
        println!("{:?}", sys::sessions().map(|s| summarize(&s)));
    }

    #[test]
    fn programs_are_recognised() {
        assert_eq!(App::from_exe("Le Mans Ultimate.exe"), Some(App::Lmu));
        assert_eq!(App::from_exe("Discord.exe"), Some(App::Discord));
        assert_eq!(App::from_exe("DiscordPTB.exe"), Some(App::Discord));
        assert_eq!(App::from_exe("Spotify.exe"), Some(App::Spotify));
        assert_eq!(App::from_exe("chrome.exe"), None);
    }

    #[test]
    fn one_row_per_app_in_order_only_when_there() {
        let rows = summarize(&[
            (App::Spotify, 0.5, true),
            (App::Discord, 0.3, false),
            (App::Discord, 0.8, false),
        ]);
        let got: Vec<_> = rows.iter().map(|r| (r.app.as_str(), r.volume)).collect();
        // No LMU (it hasn't made sound); Discord takes its loudest outlet.
        assert_eq!(got, vec![("discord", 80), ("spotify", 50)]);
    }

    #[test]
    fn the_outlet_making_sound_wins() {
        let rows = summarize(&[(App::Discord, 1.0, false), (App::Discord, 0.4, true)]);
        assert_eq!(rows[0].volume, 40);
    }
}
