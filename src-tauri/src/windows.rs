use std::path::PathBuf;
#[cfg(not(windows))]
use std::process::{Command, Stdio};

use tauri::{
    AppHandle, Emitter, Manager, Runtime, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    webview::{Color, NewWindowResponse},
};

pub const MAIN: &str = "main";
pub const QUICK_CHAT: &str = "quick-chat";
pub const POINT_AND_CHAT: &str = "point-and-chat";

/// Names the number of the open account in the address of a page. The first account needs none.
pub const ACCOUNT: &str = "account";

const LONGEST_LINK: usize = 4096;

/// The sky of the startup animation, so the window does not flash white before the page draws it.
const NIGHT: Color = Color(0x12, 0x12, 0x12, 0xff);

/// The folder in which the web view saves what the pages store.
pub struct PageData(pub PathBuf);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Request {
    /// The page itself wants to go somewhere. A script can cause this without a click.
    Navigation,
    /// The page wants a new window, as every external link in Skydocked does. WebKit asks only after a click or a key press.
    NewWindow,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
    Page,
    Browser,
    Nowhere,
}

pub fn route(request: Request, url: &Url) -> Route {
    match request {
        // WebView2 maps Tauri's custom protocol to this local origin.
        #[cfg(windows)]
        Request::Navigation
            if url.scheme() == "http"
                && url.host_str() == Some("tauri.localhost")
                && url.port().is_none()
                && url.username().is_empty()
                && url.password().is_none() =>
        {
            Route::Page
        }
        Request::Navigation if matches!(url.scheme(), "tauri" | "blob") => Route::Page,
        // WebKit asks permission for each sandboxed Page or artifact iframe with inline HTML.
        Request::Navigation if url.as_str() == "about:srcdoc" => Route::Page,
        Request::NewWindow if is_plain_web_link(url) => Route::Browser,
        _ => Route::Nowhere,
    }
}

pub(crate) fn is_plain_web_link(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && url.as_str().len() <= LONGEST_LINK
        && !hides_control_characters(url.as_str())
}

/// The parser already escapes raw control characters. Escaped tabs and line breaks are normal in a query, so they may pass.
fn hides_control_characters(address: &str) -> bool {
    address.as_bytes().windows(3).any(|code| match code {
        [b'%', b'0', b'9' | b'A' | b'a' | b'D' | b'd'] => false,
        [b'%', b'0' | b'1', _] | [b'%', b'7', b'F' | b'f'] => true,
        _ => false,
    })
}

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
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::App(address.finish().into()));
    let window = match app.try_state::<PageData>() {
        Some(folder) => window.data_directory(folder.0.clone()),
        None => window,
    };
    window.on_navigation(|url| route(Request::Navigation, url) == Route::Page).on_new_window(|url, _| {
        open_web_page(&url);
        NewWindowResponse::Deny
    })
}

/// Loads the page again for another account. The old page leaves no history entry, because it can do nothing any more.
pub fn show_account<R: Runtime>(window: &WebviewWindow<R>, number: u64) -> tauri::Result<()> {
    window.eval(format!("location.replace('index.html?{ACCOUNT}={number}')"))
}

pub fn create_main<R: Runtime>(app: &AppHandle<R>, decorated: bool, visible: bool) -> tauri::Result<()> {
    builder(app, MAIN, &[])
        .title(&app.package_info().name)
        .inner_size(1280.0, 820.0)
        .background_color(NIGHT)
        .decorations(decorated)
        .visible(visible)
        .build()
        .map(drop)
}

pub fn open_main<R: Runtime>(app: &AppHandle<R>, bot: Option<&str>) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window(MAIN) else { return Ok(()) };
    if let Some(bot) = bot {
        window.emit_to(MAIN, "bot-opened", bot)?;
    }
    window.unminimize()?;
    window.show()?;
    window.set_focus()
}

pub fn open_provider_settings<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    app.emit_to(MAIN, "provider-settings-opened", ())?;
    open_main(app, None)
}

/// X11 reads the minimized state before the window appears, and Wayland only accepts it afterwards.
pub fn show_minimized<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window(MAIN) else { return Ok(()) };
    if window.is_visible()? {
        return Ok(());
    }
    window.minimize()?;
    window.show()?;
    window.minimize()
}

/// Starts a sign-in after agentd made its address. By then WebKit has forgotten the click, so the page cannot open it.
pub fn open_sign_in(address: &str) {
    if let Ok(url) = Url::parse(address) {
        open_web_page(&url);
    }
}

pub async fn open_google_sign_in(address: &str) -> std::io::Result<()> {
    let url = Url::parse(address).map_err(std::io::Error::other)?;
    if route(Request::NewWindow, &url) != Route::Browser {
        return Err(std::io::Error::other("invalid browser address"));
    }
    #[cfg(not(windows))]
    return open_with("xdg-open".as_ref(), &url).await;
    #[cfg(windows)]
    open_in_browser(&url)
}

/// Opens a call that agentd found in a message, so no click stands behind it. Nothing but a Google Meet call may open.
#[cfg(not(windows))]
pub async fn open_meeting(opener: &std::path::Path, address: &str) -> std::io::Result<()> {
    let url = Url::parse(address).ok().filter(is_meeting).ok_or_else(|| std::io::Error::other("it is not a Google Meet link"))?;
    open_with(opener.as_os_str(), &url).await
}

#[cfg(not(windows))]
pub fn is_meeting(url: &Url) -> bool {
    let code: Vec<_> = url.path().trim_matches('/').split('-').collect();
    route(Request::NewWindow, url) == Route::Browser
        && url.scheme() == "https"
        && url.host_str() == Some("meet.google.com")
        && url.port().is_none()
        && code.iter().map(|part| part.len()).eq([3, 4, 3])
        && code.concat().bytes().all(|letter| letter.is_ascii_alphabetic())
}

#[cfg(not(windows))]
async fn open_with(opener: &std::ffi::OsStr, url: &Url) -> std::io::Result<()> {
    let mut child =
        tokio::process::Command::new(opener).arg(url.as_str()).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
    match tokio::time::timeout(std::time::Duration::from_millis(500), child.wait()).await {
        Ok(status) => status?.success().then_some(()).ok_or_else(|| std::io::Error::other("xdg-open failed")),
        Err(_) => {
            tokio::spawn(async move {
                let _ = child.wait().await;
            });
            Ok(())
        }
    }
}

pub fn open_web_page(url: &Url) {
    if route(Request::NewWindow, url) == Route::Browser {
        if let Err(error) = open_in_browser(url) {
            crate::journal::error("the browser could not open a link", &error);
        }
    } else {
        eprintln!("skydocked: did not open a link that is not a plain web address");
    }
}

#[cfg(not(windows))]
fn open_in_browser(url: &Url) -> std::io::Result<()> {
    let mut child = Command::new("xdg-open").arg(url.as_str()).stdin(Stdio::null()).stdout(Stdio::null()).spawn()?;
    drop(std::thread::spawn(move || child.wait()));
    Ok(())
}

#[cfg(windows)]
fn open_in_browser(url: &Url) -> std::io::Result<()> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

    let address: Vec<_> = url.as_str().encode_utf16().chain([0]).collect();
    // SAFETY: the validated web URL stays NUL-terminated and alive throughout this call.
    let result = unsafe { ShellExecuteW(null_mut(), windows_sys::w!("open"), address.as_ptr(), null(), null(), SW_SHOWNORMAL) };
    if result as isize <= 32 {
        return Err(std::io::Error::other(format!("ShellExecuteW failed with code {}", result as isize)));
    }
    Ok(())
}
