//! Native Win32 menus follow the theme chosen in PDF Rider.
//!
//! The window's system menu (Alt+Space) is drawn by Windows, not by the web
//! page. tao puts the whole process in uxtheme's "allow dark" mode, in which
//! such menus follow Windows' app mode: with Windows dark and PDF Rider set to
//! Light, Alt+Space opened a dark menu over a light window.
//!
//! The window's theme is always the theme in effect in the app (src/theme.ts
//! calls `setTheme`, and in Auto mode it follows Windows), and the window
//! reports every change with `ThemeChanged`. On each change the process is
//! forced into that theme for its menus, with the same undocumented uxtheme
//! entry points tao uses (SetPreferredAppMode, by ordinal).

use tauri::Theme;

/// uxtheme's `PreferredAppMode` values used here.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(i32)]
pub enum PreferredAppMode {
    ForceDark = 2,
    ForceLight = 3,
}

/// The menu mode for the window's theme.
pub fn mode_for(theme: Theme) -> PreferredAppMode {
    match theme {
        Theme::Dark => PreferredAppMode::ForceDark,
        _ => PreferredAppMode::ForceLight,
    }
}

/// Windows 10 1903: the first build where uxtheme ordinal 135 is
/// `SetPreferredAppMode`. Before it, 135 is `AllowDarkModeForApp(bool)`,
/// which must not be called with a mode.
pub const FIRST_BUILD_WITH_APP_MODE: u32 = 18362;

pub fn supports_app_mode(build: u32) -> bool {
    build >= FIRST_BUILD_WITH_APP_MODE
}

/// Makes the process's native menus follow `theme`. Does nothing where
/// uxtheme lacks the entry points (older Windows, other platforms).
pub fn apply(theme: Theme) {
    #[cfg(target_os = "windows")]
    if windows_build().is_some_and(supports_app_mode) {
        // SAFETY: the ordinals are resolved from uxtheme.dll, which tao has
        // already loaded, and only called on builds where they have these
        // signatures (the same check and signatures tao relies on).
        unsafe { set_app_mode(mode_for(theme)) };
    }
    #[cfg(not(target_os = "windows"))]
    let _ = theme;
}

#[cfg(target_os = "windows")]
fn windows_build() -> Option<u32> {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;
    let key = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion")
        .ok()?;
    let build: String = key.get_value("CurrentBuildNumber").ok()?;
    build.trim().parse().ok()
}

#[cfg(target_os = "windows")]
unsafe fn set_app_mode(mode: PreferredAppMode) {
    use winapi::um::libloaderapi::{GetModuleHandleW, GetProcAddress, LoadLibraryW};

    const SET_PREFERRED_APP_MODE: usize = 135;
    const REFRESH_IMMERSIVE_COLOR_POLICY_STATE: usize = 104;
    const FLUSH_MENU_THEMES: usize = 136;

    let name: Vec<u16> = "uxtheme.dll\0".encode_utf16().collect();
    let mut module = GetModuleHandleW(name.as_ptr());
    if module.is_null() {
        module = LoadLibraryW(name.as_ptr());
    }
    if module.is_null() {
        return;
    }
    let proc = |ordinal: usize| GetProcAddress(module, ordinal as *const i8);

    let set = proc(SET_PREFERRED_APP_MODE);
    if set.is_null() {
        return;
    }
    let set: unsafe extern "system" fn(i32) -> i32 = std::mem::transmute(set);
    set(mode as i32);

    for ordinal in [REFRESH_IMMERSIVE_COLOR_POLICY_STATE, FLUSH_MENU_THEMES] {
        let f = proc(ordinal);
        if !f.is_null() {
            let f: unsafe extern "system" fn() = std::mem::transmute(f);
            f();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menus_take_the_window_theme() {
        assert_eq!(mode_for(Theme::Light), PreferredAppMode::ForceLight);
        assert_eq!(mode_for(Theme::Dark), PreferredAppMode::ForceDark);
    }

    #[test]
    fn app_mode_only_from_windows_10_1903() {
        assert!(!supports_app_mode(17763)); // 1809: ordinal 135 is AllowDarkModeForApp
        assert!(supports_app_mode(18362));
        assert!(supports_app_mode(26100));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn reads_the_windows_build() {
        assert!(windows_build().is_some_and(|b| b > 10000));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn applying_a_theme_does_not_crash() {
        apply(Theme::Light);
        apply(Theme::Dark);
    }
}
