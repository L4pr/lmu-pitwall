//! The icon next to the Windows clock. The bridge has no window of its own and
//! keeps running when no screen is connected (a tablet that is asleep must be
//! able to come back), so this is where you see that it runs and where you quit it.
//!
//! Click: open the dashboard. Right-click: a menu with Open dashboard and Quit.

/// Show the icon. `url` is the dashboard's address on this PC.
pub fn start(url: String) {
    #[cfg(target_os = "windows")]
    std::thread::spawn(move || {
        if let Err(e) = sys::run(url) {
            tracing::warn!("Tray icon not available: {e}");
        }
    });
    #[cfg(not(target_os = "windows"))]
    let _ = url;
}

/// Quit the bridge. Every deliberate exit goes through here: a process that just
/// ends leaves a dead icon in the tray until the mouse passes over it.
pub fn exit() -> ! {
    #[cfg(target_os = "windows")]
    sys::remove_icon();
    std::process::exit(0);
}

/// Open the dashboard in the default browser on this PC.
pub fn open_dashboard(url: &str) {
    match open::that(url) {
        Ok(()) => tracing::info!("Opened browser at {url}"),
        Err(e) => tracing::warn!("Could not open browser ({url}): {e}"),
    }
}

/// The image in an .ico file that fits `size` best: the smallest one at least
/// that big, else the biggest. `None` if the file makes no sense.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn icon_image(ico: &[u8], size: u32) -> Option<&[u8]> {
    let u16_at = |i: usize| Some(u16::from_le_bytes(ico.get(i..i + 2)?.try_into().ok()?));
    let u32_at = |i: usize| Some(u32::from_le_bytes(ico.get(i..i + 4)?.try_into().ok()?) as usize);
    // Header: 6 bytes, with the image count at 4. Then 16 bytes per image:
    // width at 0 (0 means 256), data length at 8, data offset at 12.
    let mut images = Vec::new();
    for n in 0..u16_at(4)? as usize {
        let entry = 6 + n * 16;
        let width = match *ico.get(entry)? { 0 => 256, w => u32::from(w) };
        let (len, offset) = (u32_at(entry + 8)?, u32_at(entry + 12)?);
        images.push((width, ico.get(offset..offset.checked_add(len)?)?));
    }
    images.sort_by_key(|(width, _)| *width);
    images.iter().find(|(width, _)| *width >= size).or(images.last()).map(|(_, data)| *data)
}

#[cfg(target_os = "windows")]
mod sys {
    use std::sync::atomic::{AtomicIsize, AtomicU32, Ordering};
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};

    use windows::core::{w, Result, HSTRING, PCWSTR};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::HiDpi::{
        SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    };
    use windows::Win32::UI::Shell::{
        Shell_NotifyIconW, NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE, NOTIFYICONDATAW,
    };
    use windows::Win32::UI::WindowsAndMessaging::*;

    /// Sent to our window for every mouse event on the icon.
    const WM_TRAY: u32 = WM_APP + 1;
    const ICON_ID: u32 = 1;
    const MENU_OPEN: usize = 1;
    const MENU_QUIT: usize = 2;
    /// A double click is two clicks: open the dashboard once, not twice.
    const CLICK_PAUSE: Duration = Duration::from_millis(1000);

    static URL: OnceLock<String> = OnceLock::new();
    /// Our hidden window (as a number, so other threads can remove the icon); 0 = none.
    static WINDOW: AtomicIsize = AtomicIsize::new(0);
    static ICON: AtomicIsize = AtomicIsize::new(0);
    /// Windows broadcasts this when the taskbar (re)starts: the icon must be added again.
    static TASKBAR_CREATED: AtomicU32 = AtomicU32::new(0);
    static LAST_CLICK: Mutex<Option<Instant>> = Mutex::new(None);

    /// Make the icon and handle its clicks; runs until the process ends.
    pub fn run(url: String) -> Result<()> {
        let _ = URL.set(url);
        // SAFETY: plain Win32 calls. The window and its messages stay on this thread.
        unsafe {
            // A sharp icon and menu on a scaled display.
            SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

            let size = GetSystemMetrics(SM_CXSMICON);
            let icon = super::icon_image(include_bytes!("../assets/icon.ico"), size as u32)
                .and_then(|data| {
                    CreateIconFromResourceEx(data, true, 0x0003_0000, size, size, LR_DEFAULTCOLOR).ok()
                })
                .map_or_else(|| LoadIconW(None, IDI_APPLICATION), Ok)?;
            ICON.store(icon.0 as isize, Ordering::Relaxed);
            TASKBAR_CREATED.store(RegisterWindowMessageW(w!("TaskbarCreated")), Ordering::Relaxed);

            let instance = GetModuleHandleW(None)?.into();
            let class = WNDCLASSW {
                lpfnWndProc: Some(window_proc),
                hInstance: instance,
                lpszClassName: w!("LmuPitwallTray"),
                ..Default::default()
            };
            RegisterClassW(&class);
            // Never shown. Not a message-only window: those miss TaskbarCreated.
            let window = CreateWindowExW(
                WINDOW_EX_STYLE(0), class.lpszClassName, w!("LMU Pitwall"), WS_POPUP,
                0, 0, 0, 0, None, None, Some(instance), None,
            )?;
            WINDOW.store(window.0 as isize, Ordering::Relaxed);
            add_icon(window);

            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        Ok(())
    }

    pub fn remove_icon() {
        let window = WINDOW.swap(0, Ordering::Relaxed);
        if window != 0 {
            // SAFETY: only reads the struct; the window lives as long as the process.
            unsafe { let _ = Shell_NotifyIconW(NIM_DELETE, &icon_data(HWND(window as _))); }
        }
    }

    fn icon_data(window: HWND) -> NOTIFYICONDATAW {
        NOTIFYICONDATAW {
            cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: window,
            uID: ICON_ID,
            ..Default::default()
        }
    }

    unsafe fn add_icon(window: HWND) {
        let mut data = icon_data(window);
        data.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP;
        data.uCallbackMessage = WM_TRAY;
        data.hIcon = HICON(ICON.load(Ordering::Relaxed) as _);
        let tip = concat!("LMU Pitwall ", env!("CARGO_PKG_VERSION"));
        // One place stays 0: the text must end with it.
        let room = data.szTip.len() - 1;
        for (to, from) in data.szTip[..room].iter_mut().zip(tip.encode_utf16()) {
            *to = from;
        }
        if Shell_NotifyIconW(NIM_ADD, &data).as_bool() {
            tracing::info!("Tray icon added");
        } else {
            // No taskbar yet (just logged in): TaskbarCreated brings us back here.
            tracing::warn!("Tray icon not added yet: waiting for the taskbar");
        }
    }

    unsafe extern "system" fn window_proc(window: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if msg == WM_TRAY {
            match lparam.0 as u32 {
                WM_LBUTTONUP => clicked(),
                WM_RBUTTONUP => show_menu(window),
                _ => {}
            }
            return LRESULT(0);
        }
        if msg != 0 && msg == TASKBAR_CREATED.load(Ordering::Relaxed) {
            add_icon(window);
            return LRESULT(0);
        }
        DefWindowProcW(window, msg, wparam, lparam)
    }

    fn clicked() {
        let mut last = LAST_CLICK.lock().unwrap_or_else(|e| e.into_inner());
        if last.is_some_and(|t| t.elapsed() < CLICK_PAUSE) {
            return;
        }
        *last = Some(Instant::now());
        open_dashboard();
    }

    fn open_dashboard() {
        if let Some(url) = URL.get() {
            super::open_dashboard(url);
        }
    }

    unsafe fn show_menu(window: HWND) {
        let Ok(menu) = CreatePopupMenu() else { return };
        let item = |id: usize, text: &str| {
            let text = HSTRING::from(text);
            let _ = AppendMenuW(menu, MF_STRING, id, PCWSTR(text.as_ptr()));
        };
        item(MENU_OPEN, "Open dashboard");
        let _ = AppendMenuW(menu, MF_SEPARATOR, 0, None);
        item(MENU_QUIT, "Quit LMU Pitwall");
        let _ = SetMenuDefaultItem(menu, MENU_OPEN as u32, 0);

        let mut at = POINT::default();
        let _ = GetCursorPos(&mut at);
        // Both needed for the menu to close when you click elsewhere (see
        // TrackPopupMenu's remarks on notification icons).
        let _ = SetForegroundWindow(window);
        let picked = TrackPopupMenu(menu, TPM_RETURNCMD | TPM_NONOTIFY | TPM_BOTTOMALIGN, at.x, at.y, None, window, None);
        let _ = PostMessageW(Some(window), WM_NULL, WPARAM(0), LPARAM(0));
        let _ = DestroyMenu(menu);

        match picked.0 as usize {
            MENU_OPEN => open_dashboard(),
            MENU_QUIT => {
                tracing::info!("Quit from the tray — goodbye.");
                super::exit();
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::icon_image;

    #[test]
    fn picks_the_icon_image_that_fits() {
        let ico = include_bytes!("../assets/icon.ico");
        let png_width = |size| {
            let png = icon_image(ico, size).expect("an image");
            assert_eq!(&png[1..4], b"PNG");
            u32::from_be_bytes(png[16..20].try_into().unwrap())
        };
        assert_eq!(png_width(16), 16);
        assert_eq!(png_width(20), 32, "scaled display: shrink a bigger one");
        assert!(png_width(1000) >= 32, "nothing big enough: the biggest");
    }

    #[test]
    fn a_broken_icon_file_is_no_icon() {
        assert!(icon_image(&[], 16).is_none());
        assert!(icon_image(&include_bytes!("../assets/icon.ico")[..100], 16).is_none());
    }
}
