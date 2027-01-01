use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Runtime, WebviewWindow};

use crate::{
    accounts::Accounts,
    desktop::Layout,
    windows::{self, QUICK_CHAT},
};

const GAP: f64 = 16.0;

impl Layout {
    fn name(self) -> &'static str {
        match self {
            Layout::Palette => "palette",
            Layout::Panel => "panel",
            Layout::Card => "card",
            Layout::Strip => "strip",
        }
    }

    fn size(self) -> (f64, f64) {
        match self {
            Layout::Palette => (680.0, 420.0),
            Layout::Panel => (400.0, 680.0),
            Layout::Card => (380.0, 460.0),
            Layout::Strip => (920.0, 220.0),
        }
    }

    fn place(self, width: f64, height: f64) -> ((f64, f64), (f64, f64)) {
        let (own_width, own_height) = self.size();
        let margin = |available: f64| GAP.min(available / 4.0);
        let (horizontal, vertical) = (margin(width), margin(height));
        let (own_width, own_height) = (own_width.min(width - 2.0 * horizontal), own_height.min(height - 2.0 * vertical));
        let (right, bottom) = (width - own_width - horizontal, height - own_height - vertical);
        let (middle, centre) = ((width - own_width) / 2.0, (height - own_height) / 2.0);
        let position = match self {
            Layout::Palette => (middle, centre),
            Layout::Panel => (right, centre),
            Layout::Card => (right, bottom),
            Layout::Strip => (middle, bottom),
        };
        (position, (own_width, own_height))
    }
}

pub fn should_notify(focused: bool, reading: Option<&str>, thread: &str) -> bool {
    !focused || reading != Some(thread)
}

pub fn toggle<R: Runtime>(app: &AppHandle<R>, layout: Layout) -> tauri::Result<()> {
    match app.get_webview_window(QUICK_CHAT) {
        Some(window) if window.is_visible()? => window.hide(),
        _ => open(app, layout, None),
    }
}

pub fn open<R: Runtime>(app: &AppHandle<R>, layout: Layout, bot: Option<&str>) -> tauri::Result<()> {
    let window = match app.get_webview_window(QUICK_CHAT) {
        Some(window) => {
            window.emit_to(QUICK_CHAT, "quick-chat-opened", bot)?;
            window
        }
        None => create(app, layout, bot)?,
    };
    place(&window, layout)?;
    window.show()?;
    window.set_focus()
}

fn create<R: Runtime>(app: &AppHandle<R>, layout: Layout, bot: Option<&str>) -> tauri::Result<WebviewWindow<R>> {
    let (width, height) = layout.size();
    let window = windows::builder(
        app,
        QUICK_CHAT,
        &[("quick", Some(layout.name())), ("bot", bot), (windows::ACCOUNT, Some(&app.state::<Accounts>().number()))],
    )
    .title("Skydocked Quick Chat")
    .inner_size(width, height)
    .resizable(false)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false)
    .build()?;
    // Tao waits for the first configure event, and by then a tiling compositor has already chosen the size.
    window.set_resizable(false)?;
    Ok(window)
}

/// Wayland compositors ignore this and decide for themselves.
fn place<R: Runtime>(window: &WebviewWindow<R>, layout: Layout) -> tauri::Result<()> {
    let monitor = window.cursor_position().ok().and_then(|at| window.monitor_from_point(at.x, at.y).ok().flatten());
    let Some(monitor) = monitor.or(window.primary_monitor()?) else { return Ok(()) };
    let area = monitor.work_area();
    let origin = area.position.to_logical::<f64>(monitor.scale_factor());
    let size = area.size.to_logical::<f64>(monitor.scale_factor());
    let ((x, y), (width, height)) = layout.place(size.width, size.height);
    // An existing window may still be using the scale factor of another monitor.
    let factor = monitor.scale_factor();
    window.set_size(LogicalSize::new(width, height).to_physical::<u32>(factor))?;
    window.set_position(LogicalPosition::new(origin.x + x, origin.y + y).to_physical::<i32>(factor))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notices_are_suppressed_only_for_the_focused_conversation() {
        assert!(should_notify(true, None, "pip"));
        assert!(should_notify(false, Some("pip"), "pip"));
        assert!(should_notify(true, Some("marlow"), "pip"));
        assert!(!should_notify(true, Some("pip"), "pip"));
    }

    #[test]
    fn every_layout_has_its_own_place_on_the_screen() {
        assert_eq!(Layout::Palette.place(1920.0, 1080.0).0, (620.0, 330.0));
        assert_eq!(Layout::Panel.place(1920.0, 1080.0).0, (1504.0, 200.0));
        assert_eq!(Layout::Card.place(1920.0, 1080.0).0, (1524.0, 604.0));
        assert_eq!(Layout::Strip.place(1920.0, 1080.0).0, (500.0, 844.0));
    }

    #[test]
    fn reopening_on_another_monitor_fits_then_restores_every_layout() {
        for layout in [Layout::Palette, Layout::Panel, Layout::Card, Layout::Strip] {
            let ((x, y), (width, height)) = layout.place(800.0, 560.0);
            assert!(x >= GAP && y >= GAP && x + width <= 800.0 - GAP && y + height <= 560.0 - GAP);
            assert_eq!(layout.place(1920.0, 1080.0).1, layout.size());
        }
        assert_eq!(Layout::Strip.place(800.0, 560.0), ((16.0, 324.0), (768.0, 220.0)));
        assert_eq!(Layout::Panel.place(800.0, 560.0), ((384.0, 16.0), (400.0, 528.0)));
    }
}
