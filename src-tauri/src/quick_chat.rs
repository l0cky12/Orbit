use tauri::{AppHandle, Emitter, LogicalPosition, Manager, Runtime, WebviewWindow};

use crate::{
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

    /// The top left corner of the window in a free area of `width` by `height`.
    fn place(self, width: f64, height: f64) -> (f64, f64) {
        let (own_width, own_height) = self.size();
        let (right, bottom) = (width - own_width - GAP, height - own_height - GAP);
        let (middle, centre) = ((width - own_width) / 2.0, (height - own_height) / 2.0);
        match self {
            Layout::Palette => (middle, centre),
            Layout::Panel => (right, centre),
            Layout::Card => (right, bottom),
            Layout::Strip => (middle, bottom),
        }
    }
}

pub fn toggle<R: Runtime>(app: &AppHandle<R>, layout: Layout) -> tauri::Result<()> {
    match app.get_webview_window(QUICK_CHAT) {
        Some(window) if window.is_visible()? => window.hide(),
        _ => open(app, layout, None),
    }
}

/// Shows Quick Chat, with `bot` selected when there is one.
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
    windows::builder(app, QUICK_CHAT, &[("quick", Some(layout.name())), ("bot", bot)])
        .title("Orbit Quick Chat")
        .inner_size(width, height)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .build()
}

/// Puts the window in its place. Wayland compositors ignore this and decide for themselves.
fn place<R: Runtime>(window: &WebviewWindow<R>, layout: Layout) -> tauri::Result<()> {
    let monitor = window.cursor_position().ok().and_then(|at| window.monitor_from_point(at.x, at.y).ok().flatten());
    let Some(monitor) = monitor.or(window.primary_monitor()?) else { return Ok(()) };
    let area = monitor.work_area();
    let origin = area.position.to_logical::<f64>(monitor.scale_factor());
    let size = area.size.to_logical::<f64>(monitor.scale_factor());
    let (x, y) = layout.place(size.width, size.height);
    window.set_position(LogicalPosition::new(origin.x + x, origin.y + y))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_layout_has_its_own_place_on_the_screen() {
        assert_eq!(Layout::Palette.place(1920.0, 1080.0), (620.0, 330.0));
        assert_eq!(Layout::Panel.place(1920.0, 1080.0), (1504.0, 200.0));
        assert_eq!(Layout::Card.place(1920.0, 1080.0), (1524.0, 604.0));
        assert_eq!(Layout::Strip.place(1920.0, 1080.0), (500.0, 844.0));
    }
}
