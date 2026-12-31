use std::{collections::HashSet, process::Stdio, sync::LazyLock};

use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::Mutex,
};

use crate::{
    agentd::{ApiError, Client},
    providers::Selection,
    user_browser::{self, Browser, Page},
};

static ACTIVE: LazyLock<Mutex<HashSet<uuid::Uuid>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

// Opaque Windows window, process and tab identity. Never sent to the planner or webview.
struct Binding {
    request: uuid::Uuid,
    session: String,
    identity: Value,
}
static LAST_WINDOW: Mutex<Option<Binding>> = Mutex::const_new(None);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ChatTask {
    bot_id: String,
    session_id: String,
    request_id: uuid::Uuid,
    resume: Option<uuid::Uuid>,
    target: Option<String>,
    browser: Option<Page>,
}

impl ChatTask {
    fn claim(&self, used: &mut HashSet<uuid::Uuid>, session: &str) -> Result<(), ApiError> {
        if session != self.session_id || session.is_empty() || !used.insert(self.request_id) {
            return Err(ApiError::Refused("This chat changed or the request was already handled.".into()));
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(tag = "event", rename_all = "camelCase")]
enum Event {
    /// The controller has noted the open tabs and waits for the new one.
    OpenPage,
    Plan {
        observation: Value,
    },
    Finished {
        message: String,
        binding: Option<Value>,
    },
    Failed {
        message: String,
    },
}

pub async fn start(
    client: &Client,
    window: &tauri::WebviewWindow,
    draft: String,
    selection: Selection,
    direct_desktop: bool,
    chat: Option<ChatTask>,
    color: String,
) -> Result<String, ApiError> {
    let mut used = ACTIVE.try_lock().map_err(|_| ApiError::Busy("Computer Use is already open.".into()))?;
    client.require_local_controller()?;
    let unsupported = chat.is_some() && (!direct_desktop || !cfg!(any(windows, target_os = "linux")));
    if window.label() != "main" || unsupported {
        return Err(ApiError::Refused("Start Computer Use from the local main window.".into()));
    }
    if let Some(task) = &chat {
        task.claim(&mut used, &client.session_of(&task.bot_id)?)?;
    }
    let browser = match chat.as_ref().and_then(|task| task.browser.as_ref()) {
        Some(page) => {
            page.url.as_ref().map_or(Ok(()), user_browser::may_open)?;
            Some(user_browser::find(page.name)?)
        }
        None => None,
    };
    if direct_desktop || cfg!(windows) {
        window.hide().map_err(|error| ApiError::Refused(error.to_string()))?;
    }
    let result = run(client, draft, selection, direct_desktop, chat, browser, color).await;
    if direct_desktop || cfg!(windows) {
        window.show().map_err(|error| ApiError::Refused(error.to_string()))?;
    }
    result
}

#[cfg(target_os = "linux")]
fn launch_linux_app(name: &str) -> Result<(), ApiError> {
    // No shell, user-provided path, arguments or executable search through PATH.
    let candidates: &[&str] = match name {
        "Calculator" => &["gnome-calculator", "kcalc", "qalculate-gtk", "galculator", "xcalc"],
        "Editor" => &["gnome-text-editor", "mousepad", "kate", "kwrite", "gedit", "xed"],
        "Files" => &["nautilus", "dolphin", "thunar", "nemo", "pcmanfm"],
        "Discord" => &["discord"],
        "Spotify" => &["spotify"],
        _ => return Err(ApiError::Refused("That app cannot be launched here. Open it first or name a Linux app.".into())),
    };
    let program =
        candidates.iter().map(|file| std::path::Path::new("/usr/bin").join(file)).find(|path| path.is_file()).ok_or_else(|| {
            ApiError::Refused(format!("No supported {name} application found. Open the app first and ask me to switch to it."))
        })?;
    std::process::Command::new(program).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
    Ok(())
}

#[cfg(windows)]
fn windows_python() -> Result<std::path::PathBuf, ApiError> {
    use winreg::{
        RegKey,
        enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE},
    };
    for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        for minor in (11..=14).rev() {
            let path = format!(r"Software\Python\PythonCore\3.{minor}\InstallPath");
            if let Ok(key) = RegKey::predef(hive).open_subkey(path)
                && let Ok(executable) = key.get_value::<String, _>("ExecutablePath")
            {
                let executable = std::path::PathBuf::from(executable);
                if executable.is_absolute() && executable.is_file() {
                    return Ok(executable);
                }
            }
        }
    }
    Err(ApiError::Refused("Computer Use needs 64-bit Python 3.11–3.14 from python.org and Pillow.".into()))
}

async fn run(
    client: &Client,
    draft: String,
    selection: Selection,
    direct_desktop: bool,
    chat: Option<ChatTask>,
    browser: Option<Browser>,
    color: String,
) -> Result<String, ApiError> {
    if let Some(task) = &chat {
        if !client.box_placement().await?.runs_locally(&task.bot_id) {
            return Err(ApiError::Refused("Computer Use needs a Bot running on this PC.".into()));
        }
        client
            .call(reqwest::Method::POST, "/v1/computer-use/check", Some(json!({ "selection": selection, "sessionId": task.session_id })))
            .await?;
        if client.session_of(&task.bot_id)? != task.session_id {
            return Err(ApiError::Refused("The original chat changed.".into()));
        }
    }
    // Linux observes the entire desktop. Windows waits for the supervisor to request the tab.
    #[cfg(target_os = "linux")]
    if let Some(task) = &chat {
        if let (Some(browser), Some(url)) = (&browser, task.browser.as_ref().and_then(|page| page.url.as_ref())) {
            browser.open(url)?;
        } else if let Some(name) = &task.target {
            launch_linux_app(name)?;
        }
    }
    let folder = tempfile::tempdir()?;
    let package = folder.path().join("computer_use");
    std::fs::create_dir(&package)?;
    std::fs::write(package.join("__init__.py"), "")?;
    for (file, source) in SOURCES {
        std::fs::write(package.join(file), source)?;
    }
    #[cfg(windows)]
    let (mut command, module) = (Command::new(windows_python()?), "computer_use.windows");
    #[cfg(windows)]
    command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    #[cfg(not(windows))]
    let (mut command, module) = (Command::new("/usr/bin/python3"), "computer_use.session");
    let mut child = command
        .args(["-E", "-B", "-u", "-X", "utf8", "-m", module])
        .current_dir(folder.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    #[cfg(windows)]
    child.id().map(user_browser::let_raise_windows);
    let mut input = child.stdin.take().expect("piped stdin");
    let mut events = BufReader::new(child.stdout.take().expect("piped stdout")).lines();
    let mut page_url = if cfg!(windows) { chat.as_ref().and_then(|task| task.browser.as_ref()?.url.clone()) } else { None };
    let mut setup = json!({ "draft": draft, "selection": selection, "direct_desktop": direct_desktop, "color": color });
    // The Linux supervisor passes these keys directly to session.setup().
    if cfg!(windows) {
        let last = LAST_WINDOW.lock().await.take();
        if let Some(task) = &chat
            && let Some(request) = task.resume
        {
            let bound = last
                .filter(|item| item.request == request && item.session == task.session_id)
                .ok_or_else(|| ApiError::Refused("The previous window is no longer available.".into()))?;
            setup["resume"] = bound.identity;
        }
        setup["chat"] = json!(chat.is_some());
        setup["target"] = json!(chat.as_ref().and_then(|task| task.target.as_deref()));
        setup["browser"] =
            json!(browser.as_ref().map(|browser| { json!({ "name": browser.name, "path": browser.path, "opens": page_url.is_some() }) }));
    }
    input.write_all(format!("{setup}\n").as_bytes()).await?;
    while let Some(line) = events.next_line().await? {
        let event = serde_json::from_str(&line).map_err(|_| ApiError::Refused("Invalid Computer Use event.".into()))?;
        match event {
            Event::OpenPage => {
                let (Some(browser), Some(url)) = (&browser, page_url.take()) else {
                    return Err(ApiError::Refused("Computer Use asked for a page that this task does not have.".into()));
                };
                browser.open(&url)?;
                input.write_all(b"{}\n").await?;
            }
            Event::Plan { mut observation } => {
                if let Some(task) = &chat {
                    if client.session_of(&task.bot_id)? != task.session_id {
                        return Err(ApiError::Refused("The original chat changed.".into()));
                    }
                }
                observation["selection"] = json!(selection);
                let response = tokio::select! {
                    // Read the final failed/finished event even if the helper has exited.
                    _ = child.wait() => continue,
                    result = client.plan_on_device(observation) => result?,
                };
                if let Err(error) = input.write_all(format!("{response}\n").as_bytes()).await {
                    if error.kind() != std::io::ErrorKind::BrokenPipe {
                        return Err(error.into());
                    }
                }
            }
            Event::Finished { message, binding } => {
                child.wait().await?;
                if let (Some(task), Some(identity)) = (&chat, binding) {
                    *LAST_WINDOW.lock().await = Some(Binding { request: task.request_id, session: task.session_id.clone(), identity });
                }
                return Ok(message);
            }
            Event::Failed { message } => {
                child.wait().await?;
                return Err(ApiError::Refused(message));
            }
        }
    }
    Err(ApiError::Refused("Computer Use closed unexpectedly. Check Python and Pillow, plus GTK on Linux.".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binds_request_to_one_chat_once() {
        let mut used = HashSet::new();
        let task = ChatTask {
            bot_id: "bot".into(),
            session_id: "original".into(),
            request_id: uuid::Uuid::new_v4(),
            resume: None,
            target: None,
            browser: None,
        };
        assert!(task.claim(&mut used, "different").is_err());
        assert!(task.claim(&mut used, "original").is_ok());
        assert!(task.claim(&mut used, "original").is_err());
    }
}

const SOURCES: &[(&str, &str)] = &[
    ("controller.py", include_str!("../../sidecar/computer_use/controller.py")),
    ("overlay.py", include_str!("../../sidecar/computer_use/overlay.py")),
    #[cfg(windows)]
    ("windows.py", include_str!("../../sidecar/computer_use/windows.py")),
    #[cfg(windows)]
    ("windows_apps.py", include_str!("../../sidecar/computer_use/windows_apps.py")),
    #[cfg(windows)]
    ("window_identity.py", include_str!("../../sidecar/computer_use/window_identity.py")),
    ("session.py", include_str!("../../sidecar/computer_use/session.py")),
    ("tab.py", include_str!("../../sidecar/computer_use/tab.py")),
    ("portal.py", include_str!("../../sidecar/computer_use/portal.py")),
    ("wayland.py", include_str!("../../sidecar/computer_use/wayland.py")),
    ("wl_capture.py", include_str!("../../sidecar/computer_use/wl_capture.py")),
    ("wl_guard.py", include_str!("../../sidecar/computer_use/wl_guard.py")),
    ("wl_input.py", include_str!("../../sidecar/computer_use/wl_input.py")),
    ("wl_keys.py", include_str!("../../sidecar/computer_use/wl_keys.py")),
    ("wl_portal.py", include_str!("../../sidecar/computer_use/wl_portal.py")),
    ("wl_protocols.py", include_str!("../../sidecar/computer_use/wl_protocols.py")),
    ("wl_wire.py", include_str!("../../sidecar/computer_use/wl_wire.py")),
    ("x11_pointer.py", include_str!("../../sidecar/computer_use/x11_pointer.py")),
    ("x11.py", include_str!("../../sidecar/computer_use/x11.py")),
];
