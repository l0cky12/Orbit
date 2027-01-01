#[cfg(not(windows))]
use std::{
    env, fmt, io,
    path::{Path, PathBuf},
    process::Stdio,
};
use std::{sync::Mutex, time::Duration};

#[cfg(not(windows))]
use crate::hyprland::Hyprland;
#[cfg(not(windows))]
use ashpd::desktop::{ResponseError, screenshot::Screenshot};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, LogicalPosition, Manager, Monitor, Runtime};
#[cfg(not(windows))]
use tokio::{fs, process::Command};
use tokio::{
    sync::Notify,
    time::{sleep, timeout},
};

use crate::{
    Shell,
    accounts::Accounts,
    agentd::{ApiError, Client},
    providers::Selection,
    windows::{self, POINT_AND_CHAT},
};

/// Set to `mock`, this answers with a fixed picture and leaves the screen alone.
const CAPTURE_WITH: &str = "SKYDOCKED_SCREEN_CAPTURE";
const MOCK_FRAME: &[u8] = include_bytes!("../icons/icon.png");
#[cfg(any(test, not(windows)))]
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";

#[cfg(not(windows))]
const TOOL_WITHIN: Duration = Duration::from_secs(10);
/// The portal may first ask the person for permission.
#[cfg(not(windows))]
const PORTAL_WITHIN: Duration = Duration::from_secs(60);
const ANSWER_WITHIN: Duration = Duration::from_secs(180);
const CLOSED_WITHIN: Duration = Duration::from_secs(2);
/// A compositor can fade a closed window out, and the next capture must not show it.
const FADE: Duration = Duration::from_millis(400);

#[cfg(not(windows))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Tool {
    Grim,
    Portal,
    GnomeScreenshot,
    Scrot,
}

#[cfg(not(windows))]
impl fmt::Display for Tool {
    fn fmt(&self, out: &mut fmt::Formatter) -> fmt::Result {
        out.write_str(match self {
            Self::Grim => "grim",
            Self::Portal => "the desktop portal",
            Self::GnomeScreenshot => "gnome-screenshot",
            Self::Scrot => "scrot",
        })
    }
}

/// The tools worth trying in this session, best first.
#[cfg(not(windows))]
fn tools(wayland: bool, installed: impl Fn(&str) -> bool) -> Vec<Tool> {
    let order: &[Tool] =
        if wayland { &[Tool::Grim, Tool::Portal, Tool::GnomeScreenshot] } else { &[Tool::Portal, Tool::GnomeScreenshot, Tool::Scrot] };
    order.iter().copied().filter(|tool| *tool == Tool::Portal || installed(&tool.to_string())).collect()
}

#[cfg(not(windows))]
fn on_path(program: &str) -> bool {
    env::var_os("PATH").is_some_and(|path| env::split_paths(&path).any(|folder| folder.join(program).is_file()))
}

#[cfg(not(windows))]
fn on_wayland() -> bool {
    env::var_os("WAYLAND_DISPLAY").is_some_and(|display| !display.is_empty())
}

#[cfg(not(windows))]
#[derive(Debug)]
enum Failure {
    /// The person said no, so no other tool may try.
    Declined,
    Broken(String),
}

#[cfg(not(windows))]
impl From<io::Error> for Failure {
    fn from(error: io::Error) -> Self {
        Self::Broken(error.to_string())
    }
}

/// The part of the captured desktop that the window covers, as fractions of its size.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Region {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Debug, PartialEq)]
struct Capture {
    png: Vec<u8>,
    /// Whether the picture holds every monitor or only the one in use.
    every_monitor: bool,
}

#[cfg(not(windows))]
async fn capture(hyprland: Option<&Hyprland>) -> Result<Capture, String> {
    if env::var_os(CAPTURE_WITH).is_some_and(|tool| tool == "mock") {
        return Ok(Capture { png: MOCK_FRAME.to_vec(), every_monitor: false });
    }
    let output = match hyprland {
        Some(hyprland) => hyprland.focused_output().await,
        None => None,
    };
    let wayland = on_wayland();
    let tools = tools(wayland, on_path);
    first_capture(&tools, wayland, |tool| capture_with(tool, output.as_deref())).await
}

#[cfg(not(windows))]
async fn first_capture<Attempt: Future<Output = Result<Capture, Failure>>>(
    tools: &[Tool],
    wayland: bool,
    attempt: impl Fn(Tool) -> Attempt,
) -> Result<Capture, String> {
    let mut problems = Vec::new();
    for tool in tools {
        let problem = match attempt(*tool).await {
            Ok(capture) if capture.png.starts_with(PNG) => return Ok(capture),
            Ok(_) => "it did not return a PNG picture".to_owned(),
            Err(Failure::Declined) => return Err("The desktop did not allow a screenshot.".to_owned()),
            Err(Failure::Broken(problem)) => problem,
        };
        problems.push(format!("{tool}: {}", problem.trim()));
    }
    let advice = if wayland { "Install grim." } else { "Install scrot." };
    Err(format!("Skydocked could not capture the screen. {advice} ({})", problems.join("; ")))
}

#[cfg(not(windows))]
async fn capture_with(tool: Tool, output: Option<&str>) -> Result<Capture, Failure> {
    let mut command = Command::new(tool.to_string());
    let png = match tool {
        Tool::Grim => {
            if let Some(output) = output {
                command.args(["-o", output]);
            }
            finish(command.arg("-")).await?
        }
        Tool::Portal => through_portal().await?,
        Tool::GnomeScreenshot => into_file(command.arg("--file")).await?,
        Tool::Scrot => into_file(&mut command).await?,
    };
    Ok(Capture { png, every_monitor: tool != Tool::Grim || output.is_none() })
}

/// Runs a program and returns what it printed.
#[cfg(not(windows))]
async fn finish(command: &mut Command) -> io::Result<Vec<u8>> {
    let done = timeout(TOOL_WITHIN, command.stdin(Stdio::null()).kill_on_drop(true).output()).await??;
    if done.status.success() {
        return Ok(done.stdout);
    }
    let complaint = String::from_utf8_lossy(&done.stderr);
    Err(io::Error::other(format!("{} {}", done.status, complaint.lines().last().unwrap_or_default())))
}

/// Gives the program a file to write as its last argument.
/// The runtime folder is private and lives in memory, so the picture does not reach a disk.
#[cfg(not(windows))]
async fn into_file(command: &mut Command) -> io::Result<Vec<u8>> {
    let parent = env::var_os("XDG_RUNTIME_DIR").map_or_else(env::temp_dir, PathBuf::from);
    let folder = tempfile::Builder::new().prefix("skydocked-screen-").tempdir_in(parent)?;
    let file = folder.path().join("screen.png");
    finish(command.arg(&file)).await?;
    take(&file).await
}

#[cfg(not(windows))]
async fn take(file: &Path) -> io::Result<Vec<u8>> {
    let picture = fs::read(file).await;
    fs::remove_file(file).await?;
    picture
}

#[cfg(not(windows))]
async fn through_portal() -> Result<Vec<u8>, Failure> {
    let asked = async { Screenshot::request().interactive(false).modal(false).send().await?.response() };
    let answer = timeout(PORTAL_WITHIN, asked).await.map_err(io::Error::from)?;
    let shot = answer.map_err(|error| match error {
        ashpd::Error::Response(ResponseError::Cancelled) => Failure::Declined,
        error => Failure::Broken(error.to_string()),
    })?;
    let file = url::Url::parse(shot.uri().as_str()).ok().and_then(|address| address.to_file_path().ok());
    Ok(take(&file.ok_or_else(|| Failure::Broken("it did not return a file".to_owned()))?).await?)
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Area {
    fn of(monitor: &Monitor) -> Self {
        let (at, size) = (monitor.position(), monitor.size());
        Self { x: at.x.into(), y: at.y.into(), width: size.width.into(), height: size.height.into() }
    }

    /// Where this monitor is in a picture of all of them.
    fn within(self, all: &[Self]) -> Region {
        let left = all.iter().map(|area| area.x).fold(self.x, f64::min);
        let top = all.iter().map(|area| area.y).fold(self.y, f64::min);
        let right = all.iter().map(|area| area.x + area.width).fold(self.x + self.width, f64::max);
        let bottom = all.iter().map(|area| area.y + area.height).fold(self.y + self.height, f64::max);
        let (width, height) = (right - left, bottom - top);
        Region { x: (self.x - left) / width, y: (self.y - top) / height, width: self.width / width, height: self.height / height }
    }
}

struct Frame {
    png: Vec<u8>,
    region: Option<Region>,
}

/// Holds a capture only until the window collects it.
#[derive(Default)]
pub struct PointAndChat {
    frame: Mutex<Option<Result<Frame, String>>>,
    opening: tokio::sync::Mutex<()>,
    closed: Notify,
}

impl PointAndChat {
    pub fn region(&self) -> Result<Option<Region>, ApiError> {
        match &*self.frame.lock().unwrap() {
            Some(Ok(frame)) => Ok(frame.region),
            Some(Err(problem)) => Err(ApiError::Refused(problem.clone())),
            None => Err(ApiError::Missing("There is no capture of the screen.".to_owned())),
        }
    }

    pub fn take_picture(&self) -> Result<Vec<u8>, ApiError> {
        match self.frame.lock().unwrap().take() {
            Some(Ok(frame)) => Ok(frame.png),
            _ => Err(ApiError::Missing("There is no capture of the screen.".to_owned())),
        }
    }

    pub fn clear(&self) {
        self.frame.lock().unwrap().take();
        self.closed.notify_waiters();
    }

    /// Stops when the window closes, which also stops the model.
    pub async fn ask(&self, client: &Client, question: &Question) -> Result<Value, ApiError> {
        tokio::select! {
            answer = client.call_within(ANSWER_WITHIN, reqwest::Method::POST, "/v1/point-and-chat", Some(json!(question))) => answer,
            () = self.closed.notified() => Err(ApiError::Missing("The question was dismissed.".to_owned())),
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Picture {
    media_type: String,
    data: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Question {
    question: String,
    image: Picture,
    #[serde(skip_serializing_if = "Option::is_none")]
    selection: Option<Selection>,
}

pub async fn toggle<R: Runtime>(app: AppHandle<R>) {
    let done = match app.get_webview_window(POINT_AND_CHAT) {
        Some(window) => window.destroy(),
        None => open(&app).await,
    };
    if let Err(error) = done {
        crate::journal::error("Point and Chat failed", &error);
    }
}

pub async fn capture_again<R: Runtime>(app: AppHandle<R>) {
    let gone = async {
        while app.get_webview_window(POINT_AND_CHAT).is_some() {
            sleep(Duration::from_millis(20)).await;
        }
    };
    if let Some(window) = app.get_webview_window(POINT_AND_CHAT) {
        let _ = window.destroy();
    }
    if timeout(CLOSED_WITHIN, gone).await.is_ok() {
        sleep(FADE).await;
        toggle(app.clone()).await;
    }
}

/// Captures first, so that the picture never shows Skydocked's own window.
async fn open<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let shell = app.state::<Shell>();
    let Ok(_one_at_a_time) = shell.point_and_chat.opening.try_lock() else { return Ok(()) };
    #[cfg(not(windows))]
    let captured = capture(shell.hyprland.as_ref()).await;
    #[cfg(windows)]
    let monitor = monitor_in_use(app)?;
    #[cfg(windows)]
    let captured = capture_windows::capture(monitor.as_ref()).await;
    // Wayland does not tell an app where the pointer is, so there the whole desktop stays in view.
    #[cfg(not(windows))]
    let monitor = if on_wayland() { None } else { monitor_in_use(app)? };
    let everywhere: Vec<Area> = app.available_monitors()?.iter().map(Area::of).collect();
    let frame = captured.map(|capture| {
        let region = monitor.as_ref().filter(|_| capture.every_monitor && everywhere.len() > 1);
        Frame { region: region.map(|monitor| Area::of(monitor).within(&everywhere)), png: capture.png }
    });
    *shell.point_and_chat.frame.lock().unwrap() = Some(frame);

    let mut window =
        windows::builder(app, POINT_AND_CHAT, &[("point", Some("screen")), (windows::ACCOUNT, Some(&app.state::<Accounts>().number()))])
            .title("Skydocked Point & Chat")
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .visible(false);
    if let Some(monitor) = monitor {
        let LogicalPosition { x, y } = monitor.position().to_logical::<f64>(monitor.scale_factor());
        window = window.position(x, y);
    }
    window.fullscreen(true).build().map(drop)
}

fn monitor_in_use<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Option<Monitor>> {
    let pointed = app.cursor_position().ok().and_then(|at| app.monitor_from_point(at.x, at.y).ok().flatten());
    Ok(pointed.or(app.primary_monitor()?))
}

#[cfg(windows)]
#[path = "capture_windows.rs"]
mod capture_windows;

#[cfg(all(test, not(windows)))]
mod linux_tests {
    use std::future::ready;

    use super::*;

    fn picture(name: &str) -> Capture {
        Capture { png: [PNG, name.as_bytes()].concat(), every_monitor: true }
    }

    #[test]
    fn each_session_has_its_own_order_of_tools() {
        assert_eq!(tools(true, |_| true), [Tool::Grim, Tool::Portal, Tool::GnomeScreenshot]);
        assert_eq!(tools(false, |_| true), [Tool::Portal, Tool::GnomeScreenshot, Tool::Scrot]);
    }

    #[test]
    fn a_tool_that_is_not_installed_is_skipped_but_the_portal_is_always_asked() {
        assert_eq!(tools(true, |_| false), [Tool::Portal]);
        assert_eq!(tools(false, |program| program == "scrot"), [Tool::Portal, Tool::Scrot]);
    }

    #[tokio::test]
    async fn the_next_tool_is_used_after_one_fails_or_returns_no_picture() {
        let tried = Mutex::new(Vec::new());
        let captured = first_capture(&[Tool::Portal, Tool::GnomeScreenshot, Tool::Scrot], false, |tool| {
            tried.lock().unwrap().push(tool);
            ready(match tool {
                Tool::Portal => Err(Failure::Broken("no such interface".to_owned())),
                Tool::GnomeScreenshot => Ok(Capture { png: Vec::new(), every_monitor: true }),
                tool => Ok(picture(&tool.to_string())),
            })
        });
        assert_eq!(captured.await, Ok(picture("scrot")));
        assert_eq!(*tried.lock().unwrap(), [Tool::Portal, Tool::GnomeScreenshot, Tool::Scrot]);
    }

    #[tokio::test]
    async fn a_refusal_is_final() {
        let captured = first_capture(&[Tool::Portal, Tool::Scrot], false, |tool| match tool {
            Tool::Portal => ready(Err(Failure::Declined)),
            _ => panic!("asked {tool} after the person said no"),
        });
        assert_eq!(captured.await, Err("The desktop did not allow a screenshot.".to_owned()));
    }

    #[tokio::test]
    async fn a_failure_names_each_tool_and_what_to_install() {
        let captured = first_capture(&[Tool::Grim, Tool::Portal], true, |_| ready(Err(Failure::Broken("broken\n".to_owned()))));
        let expected = "Skydocked could not capture the screen. Install grim. (grim: broken; the desktop portal: broken)";
        assert_eq!(captured.await, Err(expected.to_owned()));
    }

    #[tokio::test]
    async fn a_tool_that_needs_a_file_leaves_none_behind() {
        let notes = tempfile::tempdir().unwrap();
        let note = notes.path().join("file");
        let script = "printf picture > \"$1\"; printf %s \"$1\" > \"$0\"";
        assert_eq!(into_file(Command::new("sh").args(["-c", script]).arg(&note)).await.unwrap(), b"picture");
        let file = PathBuf::from(std::fs::read_to_string(note).unwrap());
        assert!(!file.parent().unwrap().exists());
    }

    #[tokio::test]
    async fn a_failing_tool_reports_its_last_words() {
        let failed = finish(Command::new("sh").args(["-c", "echo first >&2; echo no display >&2; exit 3"])).await;
        assert_eq!(failed.unwrap_err().to_string(), "exit status: 3 no display");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_monitor_is_found_in_a_picture_of_the_whole_desktop() {
        let left = Area { x: -1920.0, y: 0.0, width: 1920.0, height: 1080.0 };
        let right = Area { x: 0.0, y: 0.0, width: 1920.0, height: 2160.0 };
        assert_eq!(left.within(&[left, right]), Region { x: 0.0, y: 0.0, width: 0.5, height: 0.5 });
        assert_eq!(right.within(&[left, right]), Region { x: 0.5, y: 0.0, width: 0.5, height: 1.0 });
    }

    #[test]
    fn a_picture_is_handed_over_once_and_dropped_when_the_window_closes() {
        let state = PointAndChat::default();
        let keep = || *state.frame.lock().unwrap() = Some(Ok(Frame { png: PNG.to_vec(), region: None }));
        keep();
        assert!(matches!(state.region(), Ok(None)));
        assert_eq!(state.take_picture().unwrap(), PNG);
        assert!(matches!(state.take_picture(), Err(ApiError::Missing(_))));
        keep();
        state.clear();
        assert!(matches!(state.region(), Err(ApiError::Missing(_))));
    }
}
