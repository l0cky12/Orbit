mod accounts;
pub mod agentd;
pub mod attachments;
#[cfg_attr(windows, path = "autostart_windows.rs")]
mod autostart;
mod bot_templates;
pub mod boxes;
pub mod browser;
pub mod byo_boxes;
pub mod cloud;
mod commands;
mod computer_use;
pub mod connectors;
mod desktop;
pub mod draft_cards;
pub mod follow;
pub mod google;
pub mod hardware;
pub mod home;
#[cfg(unix)]
mod home_route;
#[cfg(not(windows))]
mod hyprland;
pub mod journal;
pub mod kokoro;
pub mod library;
pub mod link_preview;
pub mod meetings;
pub mod memories;
pub mod multi_agent;
#[cfg_attr(windows, path = "notify_windows.rs")]
mod notify;
mod old_data;
pub mod pages;
mod point_and_chat;
pub mod policies;
pub mod providers;
mod question_card;
mod quick_chat;
pub mod reports;
mod routine_suggestions;
pub mod routines;
pub mod search;
pub mod settings_vault;
#[cfg_attr(windows, path = "shortcut_windows.rs")]
mod shortcut;
mod sign_in;
pub mod skills;
pub mod slack;
pub mod speech;
pub mod spoken;
mod sse;
pub mod store;
mod subscriptions;
#[cfg(not(windows))]
mod template_links;
#[cfg_attr(windows, path = "tray_windows.rs")]
mod tray;
pub mod triggers;
pub mod updater;
mod user_browser;
pub mod vault_form;
pub mod voice;
pub mod voice_calls;
mod windows;

use std::{env, error::Error, path::PathBuf, sync::Mutex, time::Duration};

use tauri::{
    App, AppHandle, DragDropEvent, Emitter, Manager, RunEvent, Webview, Window, WindowEvent, async_runtime,
    webview::{PageLoadEvent, PageLoadPayload},
};
use tokio::{
    sync::{mpsc, watch},
    time::{sleep, timeout},
};

use crate::{
    accounts::Accounts,
    agentd::{Launch, Link},
    attachments::send_drop,
    autostart::Autostart,
    desktop::{Action, Desktop},
    kokoro::Kokoro,
    notify::Notifier,
    point_and_chat::PointAndChat,
    shortcut::Shortcut,
    windows::{MAIN, POINT_AND_CHAT, QUICK_CHAT},
};

/// Skydocked Nightly keeps its own name, data and port, so it can run beside Skydocked.
const NIGHTLY: bool = cfg!(feature = "nightly");
#[cfg(windows)]
const NAME: &str = if NIGHTLY { "Skydocked Nightly" } else { "Skydocked" };

/// The app ID from before the rename. Folders, login entries and shortcuts of older versions have it.
const OLD_ID: &str = if NIGHTLY { "io.github.l0cky12.Orbit.Nightly" } else { "io.github.l0cky12.Orbit" };

const SETTINGS_WITHIN: Duration = Duration::from_secs(5);
const TRAY_WITHIN: Duration = Duration::from_secs(10);

struct Shell {
    autostart: Autostart,
    desktop: watch::Sender<Desktop>,
    actions: mpsc::UnboundedSender<Action>,
    tray: watch::Receiver<bool>,
    shortcut: watch::Receiver<Shortcut>,
    notifier: Notifier,
    #[cfg(not(windows))]
    hyprland: Option<hyprland::Hyprland>,
    point_and_chat: PointAndChat,
    kokoro: Kokoro,
    in_quick_chat: Mutex<Option<String>>,
}

pub fn run() {
    if kokoro::worker_requested() || voice::recognizer_requested() {
        return;
    }
    let context = tauri::generate_context!();
    #[cfg(target_os = "linux")]
    if env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--verify-preview")) {
        let version = &context.package_info().version;
        let key = context.config().plugins.0["updater"]["pubkey"].as_str().unwrap_or_default();
        if !(version.pre.is_empty() || version.pre.as_str().starts_with("rolling.nightly.") || version.pre.as_str().starts_with("nightly."))
            || !updater::rehearse(env::args_os().nth(2))
        {
            std::process::exit(1);
        }
        println!("{version} {key}");
        return;
    }
    let builder = tauri::Builder::default().plugin(
        // With the old name, a version from before the rename that still runs on Linux is the same app, and the two never
        // share the data. On Windows the installer closes the old version.
        tauri_plugin_single_instance::Builder::new()
            .dbus_id(OLD_ID)
            .callback(|app, arguments, _| {
                let action = asked_for(arguments).unwrap_or(Action::Main(None));
                if let Some(shell) = app.try_state::<Shell>() {
                    let _ = shell.actions.send(action);
                }
            })
            .build(),
    );
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_global_shortcut::Builder::new().build());
    builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(commands::handler())
        .setup(setup)
        .on_page_load(on_page_load)
        .on_window_event(on_window_event)
        .build(context)
        .expect("Skydocked could not start")
        .run(|app, event| {
            if let RunEvent::Exit = event
                && let Some(accounts) = app.try_state::<Accounts>()
            {
                async_runtime::block_on(accounts.finish());
                journal::write(journal::Level::Info, "desktop app stopped", serde_json::json!({}));
            }
        });
}

fn asked_for(arguments: impl IntoIterator<Item = String>) -> Option<Action> {
    arguments.into_iter().find_map(|argument| match argument.as_str() {
        "--quick-chat" => Some(Action::ToggleQuickChat),
        "--point-and-chat" => Some(Action::TogglePointAndChat),
        autostart::AT_LOGIN => Some(Action::AtLogin),
        _ => None,
    })
}

fn folder_in_use(folder: PathBuf) -> PathBuf {
    old_data::in_use(folder.with_file_name(OLD_ID), folder)
}

fn setup(app: &mut App) -> Result<(), Box<dyn Error>> {
    let data = app.path().app_data_dir()?;
    let mut not_moved = Vec::new();
    for folder in [data.clone(), app.path().app_local_data_dir()?, app.path().app_cache_dir()?] {
        if let Err(error) = old_data::rename(&folder.with_file_name(OLD_ID), &folder) {
            not_moved.push(error);
        }
    }
    // Hyprland binds a key to the ID and the name of the shortcut, and other desktops remember the key by them.
    #[cfg(not(windows))]
    let shortcut_id = if data.with_file_name(OLD_ID).exists() { OLD_ID.to_owned() } else { app.config().identifier.clone() };
    app.manage(windows::PageData(folder_in_use(app.path().app_local_data_dir()?)));
    let data = folder_in_use(data);
    #[cfg(windows)]
    let data = env::var_os("SKYDOCKED_DATA_DIR").or_else(|| env::var_os("ORBIT_DATA_DIR")).map(PathBuf::from).unwrap_or(data);
    let executable = tauri::utils::platform::current_exe()?;
    let launch = 'launch: {
        // A legacy desktop shortcut may still export ORBIT_AGENTD. Keep the service and UI together.
        #[cfg(target_os = "linux")]
        if updater::image(app.handle()).is_ok() {
            break 'launch Some(Launch::at(executable.with_file_name("agentd")));
        }
        Launch::find()
    };
    let accounts = Accounts::open(data.clone(), agentd::home(), launch)?;
    journal::open(accounts.current().logs(), &app.package_info().version.to_string());
    for error in not_moved {
        journal::error("a folder from before the rename was left alone", &error);
    }
    let app_id = app.config().identifier.clone();
    #[cfg(windows)]
    let autostart = Autostart::new(&app_id, executable.clone());
    #[cfg(not(windows))]
    let autostart = {
        let env = app.env();
        let program = autostart::program(executable.clone(), env.appimage, env.appdir);
        if program.is_appimage(&executable) {
            let (program, data) = (program.clone(), app.path().data_dir()?);
            async_runtime::spawn_blocking(move || {
                if let Err(error) = template_links::register(&program, &data) {
                    journal::error("bot template links could not be registered", &error);
                }
            });
        }
        Autostart::new(&app.path().config_dir()?, &app_id, program)
    };
    if let Err(error) = autostart.follow_rename(OLD_ID).and_then(|()| autostart.follow_update()) {
        journal::error("open at login could not follow an update", &error);
    }
    #[cfg(not(windows))]
    let hyprland = hyprland::Hyprland::detect();
    let first = asked_for(env::args());
    let main_first = first.is_none();

    let linked = accounts.link();
    let (desktop, _) = watch::channel(Desktop::default());
    let (actions, asked) = mpsc::unbounded_channel();
    let (tray_shown, tray) = watch::channel(false);
    let (shortcut_state, shortcut) = watch::channel(Shortcut::Off);

    async_runtime::spawn(tray::run(
        #[cfg(windows)]
        app.handle().clone(),
        desktop.subscribe(),
        linked.clone(),
        actions.clone(),
        tray_shown,
    ));
    async_runtime::spawn(shortcut::run(
        #[cfg(not(windows))]
        shortcut_id,
        #[cfg(windows)]
        app.handle().clone(),
        desktop.subscribe(),
        actions.clone(),
        shortcut_state,
    ));
    async_runtime::spawn(act(app.handle().clone(), asked, desktop.subscribe()));
    async_runtime::spawn(report_changes(app.handle().clone(), linked.clone(), tray.clone(), shortcut.clone()));
    async_runtime::spawn(quit_on_signal(app.handle().clone()));

    if let Some(action) = first {
        actions.send(action)?;
    }
    #[cfg(not(windows))]
    let decorated = hyprland.is_none();
    #[cfg(windows)]
    let decorated = true;
    app.manage(accounts);
    app.manage(Shell {
        autostart,
        desktop,
        notifier: Notifier::new(app_id, actions.clone()),
        actions,
        tray,
        shortcut,
        #[cfg(not(windows))]
        hyprland,
        point_and_chat: PointAndChat::default(),
        kokoro: Kokoro::new(data.join("kokoro-heart"), executable),
        in_quick_chat: Mutex::default(),
    });
    windows::create_main(app.handle(), decorated, main_first)?;
    #[cfg(target_os = "linux")]
    if let Some(window) = app.get_webview_window(MAIN) {
        attachments::picker::observe(&window);
    }
    Ok(())
}

fn search_path() -> Vec<PathBuf> {
    env::var_os("PATH").map(|path| env::split_paths(&path).collect()).unwrap_or_default()
}

async fn act(app: AppHandle, mut asked: mpsc::UnboundedReceiver<Action>, mut desktop: watch::Receiver<Desktop>) {
    let _ = timeout(SETTINGS_WITHIN, desktop.changed()).await;
    while let Some(action) = asked.recv().await {
        let layout = desktop.borrow().layout;
        let done = match action {
            Action::ToggleQuickChat => quick_chat::toggle(&app, layout),
            Action::QuickChat(bot) => quick_chat::open(&app, layout, Some(&bot)),
            Action::TogglePointAndChat => {
                async_runtime::spawn(point_and_chat::toggle(app.clone()));
                Ok(())
            }
            Action::AtLogin => {
                async_runtime::spawn(stay_in_tray(app.clone()));
                Ok(())
            }
            Action::Main(bot) => windows::open_main(&app, bot.as_deref()),
            Action::ProviderSettings => windows::open_provider_settings(&app),
            Action::Quit => {
                app.exit(0);
                Ok(())
            }
        };
        if let Err(error) = done {
            journal::error("a window could not open", &error);
        }
    }
}

/// At login the bar can start after Skydocked. Without a tray the window has to appear, or nothing would lead to Skydocked.
async fn stay_in_tray(app: AppHandle) {
    sleep(TRAY_WITHIN).await;
    if *app.state::<Shell>().tray.borrow() {
        return;
    }
    if let Err(error) = windows::show_minimized(&app) {
        journal::error("the main window could not open at login", &error);
    }
}

async fn report_changes(
    app: AppHandle,
    mut link: watch::Receiver<Link>,
    mut tray: watch::Receiver<bool>,
    mut shortcut: watch::Receiver<Shortcut>,
) {
    loop {
        let changed = tokio::select! {
            changed = link.changed() => changed,
            changed = tray.changed() => changed,
            changed = shortcut.changed() => changed,
        };
        if changed.is_err() {
            return;
        }
        let _ = app.emit("desktop-changed", ());
    }
}

#[cfg(windows)]
async fn quit_on_signal(app: AppHandle) {
    if tokio::signal::ctrl_c().await.is_ok() {
        app.exit(0);
    }
}

#[cfg(not(windows))]
async fn quit_on_signal(app: AppHandle) {
    use tokio::signal::unix::{SignalKind, signal};
    let listen = |kind| signal(kind).inspect_err(|error| journal::error("the desktop app cannot listen for a signal", error));
    let (Ok(mut terminate), Ok(mut interrupt)) = (listen(SignalKind::terminate()), listen(SignalKind::interrupt())) else {
        return;
    };
    tokio::select! {
        _ = terminate.recv() => {}
        _ = interrupt.recv() => {}
    }
    app.exit(0);
}

/// A page that reloads forgets its dictation and its download, so neither may go on without it.
fn on_page_load(webview: &Webview, load: &PageLoadPayload<'_>) {
    if webview.label() == MAIN
        && load.event() == PageLoadEvent::Started
        && let Some(accounts) = webview.try_state::<Accounts>()
    {
        let current = accounts.current();
        current.voice.stop();
        current.voice.downloads.cancel();
    }
}

fn on_window_event(window: &Window, event: &WindowEvent) {
    let shell = window.state::<Shell>();
    match (window.label(), event) {
        (MAIN, WindowEvent::CloseRequested { api, .. }) => {
            api.prevent_close();
            if *shell.tray.borrow() {
                window.state::<Accounts>().current().voice.stop();
                let _ = window.emit_to(MAIN, "main-hidden", ());
                let _ = window.hide();
            } else {
                window.app_handle().exit(0);
            }
        }
        (QUICK_CHAT, WindowEvent::CloseRequested { api, .. }) => {
            api.prevent_close();
            let _ = window.hide();
        }
        (MAIN | QUICK_CHAT, WindowEvent::DragDrop(DragDropEvent::Drop { paths, position })) => {
            send_drop(window, *position, paths);
        }
        (label, WindowEvent::Destroyed) => {
            if label == POINT_AND_CHAT {
                shell.point_and_chat.clear();
            }
            if label == QUICK_CHAT {
                *shell.in_quick_chat.lock().unwrap() = None;
            }
            window.state::<Accounts>().current().follows.stop(label, None);
        }
        _ => {}
    }
}
