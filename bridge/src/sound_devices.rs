//! The PC's default sound devices, for the sound and mic switches on the
//! Discord screen. Which devices the switches use is set in the dashboard's
//! Settings and saved here, in `%APPDATA%\LMUPitwall\sound_switches.json`,
//! so every screen shows the same; the bridge lists the devices and makes one
//! the default. Blocking calls: run from `spawn_blocking`.

use std::path::{Path, PathBuf};

use crate::protocol::messages::{SoundDefaults, SoundDevice, SoundSwitches};

fn switches_path() -> PathBuf {
    let base = std::env::var("APPDATA").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("."));
    base.join("LMUPitwall").join("sound_switches.json")
}

fn load_from(path: &Path) -> SoundSwitches {
    std::fs::read(path).ok().and_then(|d| serde_json::from_slice(&d).ok()).unwrap_or_default()
}

fn save_to(path: &Path, s: &SoundSwitches) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(s)?)?;
    std::fs::rename(&tmp, path)
}

/// The saved switch settings; all off when there are none (yet).
pub fn load_switches() -> SoundSwitches {
    load_from(&switches_path())
}

pub fn save_switches(s: &SoundSwitches) -> std::io::Result<()> {
    // Saves from two screens at once mustn't share the temporary file.
    static SAVING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _one_at_a_time = SAVING.lock().unwrap_or_else(|e| e.into_inner());
    save_to(&switches_path(), s)
}

/// Every device plugged in, and which Windows uses now.
pub fn current() -> Result<(Vec<SoundDevice>, SoundDefaults), String> {
    Ok((sys::devices().map_err(|e| e.to_string())?, sys::defaults()))
}

/// The device with this id, if it is plugged in and of the right kind.
fn check<'a>(devices: &'a [SoundDevice], id: &str, input: bool) -> Result<&'a SoundDevice, String> {
    devices.iter().find(|d| d.id == id && d.input == input).ok_or_else(|| {
        let what = if input { "That microphone" } else { "That sound output" };
        format!("{what} isn't plugged into the PC (any more)")
    })
}

/// Sound on `main` for everything and `comms` for calls (they may be the same).
pub fn set_output(main: &str, comms: &str) -> Result<(), String> {
    let devices = sys::devices().map_err(|e| e.to_string())?;
    check(&devices, main, false)?;
    check(&devices, comms, false)?;
    sys::set_default(main, &[sys::Role::Console, sys::Role::Multimedia])
        .and_then(|_| sys::set_default(comms, &[sys::Role::Communications]))
        .map_err(|e| format!("Couldn't switch the sound: {e}"))
}

/// The microphone `id` for everything and for calls.
pub fn set_mic(id: &str) -> Result<(), String> {
    let devices = sys::devices().map_err(|e| e.to_string())?;
    check(&devices, id, true)?;
    sys::set_default(id, &[sys::Role::Console, sys::Role::Multimedia, sys::Role::Communications])
        .map_err(|e| format!("Couldn't switch the microphone: {e}"))
}

#[cfg(windows)]
mod sys {
    use std::ffi::c_void;

    use windows::core::{Interface, GUID, HRESULT, IUnknown, PCWSTR, PWSTR};
    use windows::Win32::Foundation::PROPERTYKEY;
    use windows::Win32::Media::Audio::{
        eCapture, eCommunications, eConsole, eMultimedia, eRender, EDataFlow, ERole, IMMDevice,
        IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::StructuredStorage::{PropVariantClear, PropVariantToStringAlloc};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ,
    };

    use crate::protocol::messages::{SoundDefaults, SoundDevice};

    #[derive(Debug, Clone, Copy)]
    pub enum Role {
        Console,
        Multimedia,
        Communications,
    }

    impl Role {
        fn erole(self) -> ERole {
            match self {
                Role::Console => eConsole,
                Role::Multimedia => eMultimedia,
                Role::Communications => eCommunications,
            }
        }
    }

    /// The name Windows shows for a device (`PKEY_Device_FriendlyName`).
    const FRIENDLY_NAME: PROPERTYKEY = PROPERTYKEY {
        fmtid: GUID::from_u128(0xa45c254e_df1c_4efd_8020_67d146a850e0),
        pid: 14,
    };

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

    /// Copy a string COM allocated, then free it.
    unsafe fn take(p: PWSTR) -> String {
        // SAFETY: the caller hands over a valid COM-allocated string.
        unsafe {
            let s = p.to_string().unwrap_or_default();
            CoTaskMemFree(Some(p.0 as *const c_void));
            s
        }
    }

    unsafe fn id_of(d: &IMMDevice) -> windows::core::Result<String> {
        // SAFETY: GetId returns a COM-allocated string, which `take` frees.
        unsafe { Ok(take(d.GetId()?)) }
    }

    unsafe fn name_of(d: &IMMDevice) -> windows::core::Result<String> {
        // SAFETY: the PROPVARIANT is cleared and the string freed before returning.
        unsafe {
            let store = d.OpenPropertyStore(STGM_READ)?;
            let mut value = store.GetValue(&FRIENDLY_NAME)?;
            let name = PropVariantToStringAlloc(&value).map(|p| take(p));
            let _ = PropVariantClear(&mut value);
            name
        }
    }

    fn enumerator() -> windows::core::Result<IMMDeviceEnumerator> {
        // SAFETY: plain COM object creation.
        unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }
    }

    /// Every speaker/headphone and microphone that is plugged in.
    pub fn devices() -> windows::core::Result<Vec<SoundDevice>> {
        let _com = Com::init();
        let devices = enumerator()?;
        let mut out = Vec::new();
        for (flow, input) in [(eRender, false), (eCapture, true)] {
            // SAFETY: COM calls on interfaces windows-rs owns and releases.
            unsafe {
                let list = devices.EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE)?;
                for i in 0..list.GetCount()? {
                    let Ok(d) = list.Item(i) else { continue };
                    let (Ok(id), Ok(name)) = (id_of(&d), name_of(&d)) else { continue };
                    out.push(SoundDevice { id, name, input });
                }
            }
        }
        Ok(out)
    }

    /// The device Windows uses now for each job.
    pub fn defaults() -> SoundDefaults {
        let _com = Com::init();
        let Ok(devices) = enumerator() else { return SoundDefaults::default() };
        let get = |flow: EDataFlow, role: ERole| {
            // SAFETY: as above.
            unsafe { devices.GetDefaultAudioEndpoint(flow, role).and_then(|d| id_of(&d)).ok() }
        };
        SoundDefaults {
            out_main: get(eRender, eConsole),
            out_comms: get(eRender, eCommunications),
            mic_main: get(eCapture, eConsole),
            mic_comms: get(eCapture, eCommunications),
        }
    }

    /// Windows' own (undocumented, but stable since Windows 7) way to change the
    /// default device: what the Sound settings and tools like EarTrumpet use.
    const CLSID_POLICY_CONFIG: GUID = GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);
    const IID_POLICY_CONFIG: GUID = GUID::from_u128(0xf8679f50_850a_41cf_9c72_430f290290c8);

    /// IPolicyConfig's method table: IUnknown's 3, ten we don't use, then
    /// SetDefaultEndpoint.
    #[repr(C)]
    struct PolicyConfigVtbl {
        _before: [usize; 13],
        set_default_endpoint: unsafe extern "system" fn(this: *mut c_void, id: PCWSTR, role: ERole) -> HRESULT,
    }

    /// Make the device with this id the default for each role.
    pub fn set_default(id: &str, roles: &[Role]) -> windows::core::Result<()> {
        let _com = Com::init();
        let wide: Vec<u16> = id.encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: the object is asked for IPolicyConfig, so its first field is
        // that interface's method table; the pointer is released after use and
        // `wide` outlives every call.
        unsafe {
            let unknown: IUnknown = CoCreateInstance(&CLSID_POLICY_CONFIG, None, CLSCTX_ALL)?;
            let mut raw: *mut c_void = std::ptr::null_mut();
            unknown.query(&IID_POLICY_CONFIG, &mut raw).ok()?;
            let config = IUnknown::from_raw(raw);
            let vtbl = &**(raw as *const *const PolicyConfigVtbl);
            let mut result = Ok(());
            for role in roles {
                if let Err(e) = (vtbl.set_default_endpoint)(config.as_raw(), PCWSTR(wide.as_ptr()), role.erole()).ok() {
                    result = Err(e);
                }
            }
            result
        }
    }
}

/// Elsewhere (development only) there are no sound devices.
#[cfg(not(windows))]
mod sys {
    use crate::protocol::messages::{SoundDefaults, SoundDevice};

    #[derive(Debug, Clone, Copy)]
    pub enum Role {
        Console,
        Multimedia,
        Communications,
    }

    pub fn devices() -> Result<Vec<SoundDevice>, String> {
        Ok(Vec::new())
    }

    pub fn defaults() -> SoundDefaults {
        SoundDefaults::default()
    }

    pub fn set_default(_: &str, _: &[Role]) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dev(id: &str, input: bool) -> SoundDevice {
        SoundDevice { id: id.into(), name: format!("Device {id}"), input }
    }

    /// Reads (never changes) this PC's devices: `cargo test live_sound_devices -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn live_sound_devices() {
        let (devices, defaults) = current().unwrap();
        for d in devices {
            println!("{} {:?}", if d.input { "mic" } else { "out" }, d.name);
        }
        println!("{defaults:?}");
    }

    /// Sets each default to the device it already is (so nothing changes) and
    /// checks Windows took the call: `cargo test live_set_same_defaults -- --ignored`.
    #[test]
    #[ignore]
    fn live_set_same_defaults() {
        let before = sys::defaults();
        if let (Some(main), Some(comms)) = (&before.out_main, &before.out_comms) {
            set_output(main, comms).unwrap();
        }
        // Only when one microphone does both jobs: set_mic sets both.
        if let (Some(main), Some(comms)) = (&before.mic_main, &before.mic_comms) {
            if main == comms {
                set_mic(main).unwrap();
            }
        }
        assert_eq!(sys::defaults(), before);
    }

    #[test]
    fn switches_survive_a_restart_and_start_off() {
        use crate::protocol::messages::{MicPreset, SoundPreset};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sub").join("sound_switches.json");
        assert_eq!(load_from(&path), SoundSwitches::default());
        assert!(!load_from(&path).sound_on && !load_from(&path).mic_on);

        let s = SoundSwitches {
            sound_on: true,
            sound: [
                SoundPreset { label: "Headset".into(), main: "Arctis Pro Wireless Game".into(), comms: "Arctis Pro Wireless Chat".into() },
                SoundPreset { label: String::new(), main: "Fifine".into(), comms: String::new() },
            ],
            mic_on: false,
            mic: [MicPreset { label: "A".into(), device: "Arctis".into() }, MicPreset::default()],
        };
        save_to(&path, &s).unwrap();
        assert_eq!(load_from(&path), s);

        // A broken or partial file: what can be read, the rest off/empty.
        std::fs::write(&path, br#"{"mic_on": true}"#).unwrap();
        assert_eq!(load_from(&path), SoundSwitches { mic_on: true, ..Default::default() });
        std::fs::write(&path, b"not json").unwrap();
        assert_eq!(load_from(&path), SoundSwitches::default());
    }

    #[test]
    fn only_a_plugged_in_device_of_the_right_kind() {
        let devices = [dev("out", false), dev("mic", true)];
        assert!(check(&devices, "out", false).is_ok());
        assert!(check(&devices, "mic", true).is_ok());
        assert_eq!(check(&devices, "mic", false).unwrap_err(), "That sound output isn't plugged into the PC (any more)");
        assert_eq!(check(&devices, "gone", true).unwrap_err(), "That microphone isn't plugged into the PC (any more)");
    }
}
