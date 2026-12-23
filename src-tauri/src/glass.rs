//! The frosted glass behind the sidebar.
//!
//! Pero never blurs anything itself. It asks the system to blur what lies
//! behind the window, and the interface leaves the sidebar see-through:
//!
//! - macOS: the "sidebar" material, the same one Finder uses.
//! - Windows 11: Acrylic.
//! - Linux: the blur of KDE Plasma and GNOME, see `glass/linux.rs`.
//!
//! Where a system has no blur, `find` returns `None`. The window is then a
//! normal opaque one, and the sidebar keeps its plain color.
//!
//! The user can turn the glass off in the settings. The system then stops
//! blurring, and the interface paints the sidebar in its plain color.

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub use linux::Glass;

#[cfg(not(target_os = "linux"))]
pub struct Glass;

#[cfg(not(target_os = "linux"))]
impl Glass {
    pub fn find() -> Option<Self> {
        // The first public Windows with a fast Acrylic is 11 22H2. The older
        // kind makes a window lag behind the mouse while it is moved.
        #[cfg(windows)]
        if windows_version::OsVersion::current().build < 22621 {
            return None;
        }
        Some(Self)
    }

    /// Gets a new window ready, with or without glass.
    pub fn prepare(&self, window: &tauri::WebviewWindow, on: bool) -> tauri::Result<()> {
        self.show(window, on)
    }

    /// Turns the glass of the window on or off.
    pub fn show(&self, window: &tauri::WebviewWindow, on: bool) -> tauri::Result<()> {
        use tauri::window::{Effect, EffectsBuilder};

        // Tauri cannot remove the glass of macOS, and would add a second one
        // on top of the first.
        #[cfg(target_os = "macos")]
        window.run_on_main_thread({
            let window = window.clone();
            move || {
                let _ = window_vibrancy::clear_vibrancy(&window);
            }
        })?;
        // Each system picks the effect it knows and ignores the other one.
        let effects = EffectsBuilder::new().effects([Effect::Sidebar, Effect::Acrylic]);
        window.set_effects(on.then(|| effects.build()))
    }

    pub fn forget(&self, _label: &str) {}
}
