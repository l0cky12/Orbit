use std::process::{Command, Stdio};

use tauri::{AppHandle, Emitter, Manager, Runtime, Url, WebviewUrl, WebviewWindowBuilder, webview::NewWindowResponse};

pub const MAIN: &str = "main";
pub const QUICK_CHAT: &str = "quick-chat";

/// A window that shows the app and opens web links in the browser.
pub fn builder<'a, R: Runtime>(
    app: &'a AppHandle<R>,
    label: &str,
    query: &[(&str, Option<&str>)],
) -> WebviewWindowBuilder<'a, R, AppHandle<R>> {
    let mut address = url::form_urlencoded::Serializer::new("index.html?".to_owned());
    for (name, value) in query {
        if let Some(value) = value {
            address.append_pair(name, value);
        }
    }
    WebviewWindowBuilder::new(app, label, WebviewUrl::App(address.finish().into()))
        .on_navigation(|url| {
            let own = url.scheme() == "tauri";
            if !own {
                open_in_browser(url);
            }
            own
        })
        .on_new_window(|url, _| {
            open_in_browser(&url);
            NewWindowResponse::Deny
        })
}

pub fn create_main<R: Runtime>(app: &AppHandle<R>, decorated: bool, visible: bool) -> tauri::Result<()> {
    builder(app, MAIN, &[]).title("Orbit").inner_size(1280.0, 820.0).decorations(decorated).visible(visible).build().map(drop)
}

/// Shows the main window, with `bot` selected when there is one.
pub fn open_main<R: Runtime>(app: &AppHandle<R>, bot: Option<&str>) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window(MAIN) else { return Ok(()) };
    if let Some(bot) = bot {
        window.emit_to(MAIN, "bot-opened", bot)?;
    }
    window.unminimize()?;
    window.show()?;
    window.set_focus()
}

fn open_in_browser(url: &Url) {
    if !matches!(url.scheme(), "http" | "https") {
        return;
    }
    let opened = Command::new("xdg-open").arg(url.as_str()).stdin(Stdio::null()).stdout(Stdio::null()).spawn();
    match opened {
        Ok(mut child) => drop(std::thread::spawn(move || child.wait())),
        Err(error) => eprintln!("orbit: cannot open the browser: {error}"),
    }
}
