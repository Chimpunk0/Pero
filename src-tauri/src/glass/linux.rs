//! On Wayland, a program sends the desktop a request to blur a part of its
//! window. There are two dialects of this request:
//!
//! - `ext-background-effect-v1`, the standard: Plasma 6.7 and GNOME 51 or newer.
//! - `org_kde_kwin_blur`, KDE's own older one: earlier versions of Plasma.
//!
//! The desktop announces what it understands, so nothing here has to know the
//! name or version of the desktop.

use gtk::{gdk, glib::translate::ToGlibPtr, prelude::*};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use wayland_client::{
    backend::{Backend, ObjectId},
    delegate_noop,
    globals::{registry_queue_init, GlobalListContents},
    protocol::{
        wl_compositor::WlCompositor, wl_region::WlRegion, wl_registry::WlRegistry,
        wl_surface::WlSurface,
    },
    Connection, Dispatch, Proxy, QueueHandle, WEnum,
};
use wayland_protocols::ext::background_effect::v1::client::{
    ext_background_effect_manager_v1::{self, Capability, ExtBackgroundEffectManagerV1},
    ext_background_effect_surface_v1::ExtBackgroundEffectSurfaceV1,
};
use wayland_protocols_plasma::blur::client::{
    org_kde_kwin_blur::OrgKdeKwinBlur, org_kde_kwin_blur_manager::OrgKdeKwinBlurManager,
};

enum Manager {
    Standard(ExtBackgroundEffectManagerV1),
    Kde(OrgKdeKwinBlurManager),
}

/// The blur of one window.
enum Blur {
    Standard(ExtBackgroundEffectSurfaceV1),
    Kde(OrgKdeKwinBlur),
}

impl Blur {
    fn remove(self) {
        match self {
            Blur::Standard(blur) => blur.destroy(),
            Blur::Kde(blur) => blur.release(),
        }
    }
}

/// Can be cloned freely: all clones are the same glass.
#[derive(Clone)]
pub struct Glass(Arc<Inner>);

struct Inner {
    connection: Connection,
    queue: QueueHandle<Answers>,
    compositor: WlCompositor,
    manager: Manager,
    /// True on KDE. It measures from the edge of the window, and all others
    /// from the edge of the shadow around it.
    ignores_shadow: bool,
    /// Whether the user wants glass.
    on: AtomicBool,
    blurs: Mutex<HashMap<String, Blur>>,
}

impl Glass {
    pub fn find() -> Option<Self> {
        let display = gdk::Display::default()?;
        if !display.backend().is_wayland() {
            return None;
        }
        // SAFETY: The check above makes sure this is a Wayland display. GTK
        // keeps the connection open until the program ends.
        let (backend, ignores_shadow) = unsafe {
            let display = display.as_ptr() as *mut gdk_wayland_sys::GdkWaylandDisplay;
            let connection = gdk_wayland_sys::gdk_wayland_display_get_wl_display(display);
            (
                Backend::from_foreign_display(connection.cast()),
                // Only KDE offers to draw title bars for its programs.
                gdk_wayland_sys::gdk_wayland_display_prefers_ssd(display) != 0,
            )
        };
        let connection = Connection::from_backend(backend);
        let (globals, mut events) = registry_queue_init::<Answers>(&connection).ok()?;
        let queue = events.handle();
        let compositor = globals.bind(&queue, 1..=4, ()).ok()?;

        // A desktop can know the standard and still have its blur turned off.
        // It says so right after the manager is created.
        let standard = globals.bind(&queue, 1..=1, ()).ok();
        let mut answers = Answers::default();
        events.roundtrip(&mut answers).ok()?;

        let manager = match standard {
            Some(manager) if answers.can_blur => Manager::Standard(manager),
            _ => Manager::Kde(globals.bind(&queue, 1..=1, ()).ok()?),
        };
        Some(Self(Arc::new(Inner {
            connection,
            queue,
            compositor,
            manager,
            ignores_shadow,
            on: AtomicBool::new(false),
            blurs: Mutex::new(HashMap::new()),
        })))
    }

    /// Gets a new window ready, with or without glass. It has to be hidden
    /// until then, to notice when it is shown.
    pub fn prepare(&self, window: &tauri::WebviewWindow, on: bool) -> tauri::Result<()> {
        self.0.on.store(on, Ordering::Relaxed);
        let glass = self.clone();
        let label = window.label().to_string();
        window.with_webview(move |webview| {
            let page = webview.inner();
            let Some(toplevel) = page.toplevel() else {
                return;
            };
            page.connect_size_allocate({
                let glass = glass.clone();
                let label = label.clone();
                move |page, _| match glass.0.blurs.lock().unwrap().get(&label) {
                    // The surface of a hidden window is gone. Asking to blur
                    // it is an error that would end the program.
                    Some(blur) if page.is_mapped() => glass.0.set_area(blur, page),
                    _ => {}
                }
            });
            // Every time a window is shown, it gets a new surface without blur.
            toplevel.connect_map_event(move |_, _| {
                glass.0.renew(&label, &page);
                gtk::glib::Propagation::Proceed
            });
        })
    }

    /// Turns the glass of the window on or off.
    pub fn show(&self, window: &tauri::WebviewWindow, on: bool) -> tauri::Result<()> {
        let glass = self.clone();
        let label = window.label().to_string();
        window.with_webview(move |webview| {
            glass.0.on.store(on, Ordering::Relaxed);
            let page = webview.inner();
            // A hidden window gets its blur, or none, when it is shown.
            if page.is_mapped() {
                glass.0.renew(&label, &page);
            }
        })
    }

    /// Drops the blur handle of a closed window.
    pub fn forget(&self, label: &str) {
        if let Some(old) = self.0.blurs.lock().unwrap().remove(label) {
            old.remove();
            let _ = self.0.connection.flush();
        }
    }
}

impl Inner {
    /// Replaces the blur of one window with a new one, or with none.
    fn renew(&self, label: &str, page: &impl IsA<gtk::Widget>) {
        let mut blurs = self.blurs.lock().unwrap();
        // First the old one: a surface with two of them is an error.
        if let Some(old) = blurs.remove(label) {
            old.remove();
        }
        let Some(surface) = self.surface_of(page) else {
            return;
        };
        if self.on.load(Ordering::Relaxed) {
            let blur = self.blur(&surface);
            self.set_area(&blur, page);
            blurs.insert(label.to_string(), blur);
            return;
        }
        // KDE's older dialect wants to be told separately.
        if let Manager::Kde(manager) = &self.manager {
            manager.unset(&surface);
        }
        self.send(page);
    }

    fn blur(&self, surface: &WlSurface) -> Blur {
        match &self.manager {
            Manager::Standard(manager) => {
                Blur::Standard(manager.get_background_effect(surface, &self.queue, ()))
            }
            Manager::Kde(manager) => Blur::Kde(manager.create(surface, &self.queue, ())),
        }
    }

    fn set_area(&self, blur: &Blur, page: &impl IsA<gtk::Widget>) {
        let area = page.allocation();
        // The page fills the window, so it starts where the shadow ends.
        let (x, y) = match self.ignores_shadow {
            true => (0, 0),
            false => (area.x(), area.y()),
        };
        let region = self.compositor.create_region(&self.queue, ());
        region.add(x, y, area.width(), area.height());
        match blur {
            Blur::Standard(blur) => blur.set_blur_region(Some(&region)),
            Blur::Kde(blur) => {
                blur.set_region(Some(&region));
                blur.commit();
            }
        }
        region.destroy();
        self.send(page);
    }

    fn send(&self, page: &impl IsA<gtk::Widget>) {
        let _ = self.connection.flush();
        // The desktop applies the change together with the next drawn frame.
        page.queue_draw();
    }

    fn surface_of(&self, page: &impl IsA<gtk::Widget>) -> Option<WlSurface> {
        let window = page.toplevel()?.window()?;
        // SAFETY: `find` only succeeds on Wayland, so this is a Wayland window.
        // The pointer is null until GTK has created the surface, and `from_ptr`
        // refuses anything that is not a surface.
        unsafe {
            let window: *mut gdk::ffi::GdkWindow = window.to_glib_none().0;
            let surface = gdk_wayland_sys::gdk_wayland_window_get_wl_surface(window.cast());
            if surface.is_null() {
                return None;
            }
            let id = ObjectId::from_ptr(WlSurface::interface(), surface.cast()).ok()?;
            WlSurface::from_id(&self.connection, id).ok()
        }
    }
}

/// Collects what the desktop answers. Only one answer matters here.
#[derive(Default)]
struct Answers {
    can_blur: bool,
}

impl Dispatch<ExtBackgroundEffectManagerV1, ()> for Answers {
    fn event(
        answers: &mut Self,
        _: &ExtBackgroundEffectManagerV1,
        event: ext_background_effect_manager_v1::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        if let ext_background_effect_manager_v1::Event::Capabilities { flags } = event {
            answers.can_blur =
                matches!(flags, WEnum::Value(flags) if flags.contains(Capability::Blur));
        }
    }
}

impl Dispatch<WlRegistry, GlobalListContents> for Answers {
    fn event(
        _: &mut Self,
        _: &WlRegistry,
        _: <WlRegistry as Proxy>::Event,
        _: &GlobalListContents,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
    }
}

delegate_noop!(Answers: ignore WlCompositor);
delegate_noop!(Answers: ignore WlRegion);
delegate_noop!(Answers: ignore ExtBackgroundEffectSurfaceV1);
delegate_noop!(Answers: ignore OrgKdeKwinBlurManager);
delegate_noop!(Answers: ignore OrgKdeKwinBlur);
