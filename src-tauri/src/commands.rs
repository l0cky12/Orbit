use std::collections::BTreeMap;

use serde::Serialize;
use tauri::{
    AppHandle, Manager, State, WebviewWindow, Wry, async_runtime,
    ipc::{Channel, Invoke},
};

use crate::{
    Shell,
    agentd::{ApiError, Decision, Link},
    desktop::{Action, Desktop},
    follow::{Update, follow as follow_bot},
    hyprland::Report,
    notify::Notice,
    providers::{Cli, Login, LoginMethod, Overview, Selection},
    shortcut::Shortcut,
    windows::QUICK_CHAT,
};

type Answer<T = ()> = Result<T, ApiError>;

pub fn handler() -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        cancel_login,
        decide,
        desktop_status,
        follow,
        forget_bot,
        hide_quick_chat,
        load_documents,
        login_status,
        looking_at,
        notify,
        open_main,
        provider_overview,
        remove_document,
        reset_conversations,
        save_document,
        send_message,
        show_quick_chat,
        start_login,
        stop_turn,
        submit_login_code,
        sync_desktop,
    ]
}

#[tauri::command]
async fn load_documents(shell: State<'_, Shell>) -> Answer<BTreeMap<String, String>> {
    Ok(shell.documents.load()?)
}

#[tauri::command]
async fn save_document(shell: State<'_, Shell>, key: String, text: String) -> Answer {
    Ok(shell.documents.save(&key, &text)?)
}

#[tauri::command]
async fn remove_document(shell: State<'_, Shell>, key: String) -> Answer {
    Ok(shell.documents.remove(&key)?)
}

#[tauri::command]
async fn follow(window: WebviewWindow, shell: State<'_, Shell>, bot_id: String, updates: Channel<Update>) -> Answer {
    let client = shell.client.clone();
    let bot = bot_id.clone();
    let task = async_runtime::spawn(async move {
        follow_bot(&client, &bot, |update| drop(updates.send(update))).await;
    });
    if let Some(earlier) = shell.follows.lock().unwrap().insert((window.label().to_owned(), bot_id), task) {
        earlier.abort();
    }
    Ok(())
}

#[tauri::command]
async fn send_message(
    shell: State<'_, Shell>,
    bot_id: String,
    bot_name: String,
    turn_id: String,
    text: String,
    selection: Option<Selection>,
) -> Answer {
    shell.client.send(&bot_id, &bot_name, &turn_id, &text, selection.as_ref()).await
}

#[tauri::command]
async fn provider_overview(shell: State<'_, Shell>) -> Answer<Overview> {
    shell.client.providers().await
}

#[tauri::command]
async fn login_status(shell: State<'_, Shell>, provider: Cli) -> Answer<Option<Login>> {
    shell.client.login(provider).await
}

#[tauri::command]
async fn start_login(shell: State<'_, Shell>, provider: Cli, method: LoginMethod) -> Answer<Option<Login>> {
    shell.client.start_login(provider, method).await
}

#[tauri::command]
async fn submit_login_code(shell: State<'_, Shell>, provider: Cli, code: String) -> Answer<Option<Login>> {
    shell.client.submit_login_code(provider, &code).await
}

#[tauri::command]
async fn cancel_login(shell: State<'_, Shell>, provider: Cli) -> Answer<Option<Login>> {
    shell.client.cancel_login(provider).await
}

#[tauri::command]
async fn stop_turn(shell: State<'_, Shell>, bot_id: String, turn_id: String) -> Answer {
    shell.client.stop(&bot_id, &turn_id).await
}

#[tauri::command]
async fn decide(shell: State<'_, Shell>, bot_id: String, call_id: String, allow: bool) -> Answer {
    let decision = if allow { Decision::Approve } else { Decision::Deny };
    shell.client.decide(&bot_id, &call_id, decision).await
}

#[tauri::command]
async fn forget_bot(shell: State<'_, Shell>, bot_id: String) -> Answer {
    shell.client.forget(&bot_id).await
}

#[tauri::command]
async fn reset_conversations(shell: State<'_, Shell>) -> Answer {
    shell.client.forget_all().await
}

#[tauri::command]
async fn sync_desktop(app: AppHandle, shell: State<'_, Shell>, desktop: Desktop) -> Answer {
    let new_layout = desktop.layout != shell.desktop.borrow().layout;
    if new_layout && let Some(window) = app.get_webview_window(QUICK_CHAT) {
        let _ = window.destroy();
    }
    shell.desktop.send_replace(desktop);
    Ok(())
}

#[tauri::command]
async fn looking_at(shell: State<'_, Shell>, bot_id: String) -> Answer {
    *shell.in_quick_chat.lock().unwrap() = Some(bot_id);
    Ok(())
}

#[tauri::command]
async fn notify(app: AppHandle, shell: State<'_, Shell>, notice: Notice) -> Answer {
    let quick_chat_focused = app.get_webview_window(QUICK_CHAT).is_some_and(|window| window.is_focused().unwrap_or(false));
    let seen = quick_chat_focused && shell.in_quick_chat.lock().unwrap().as_ref() == Some(&notice.bot_id);
    if seen {
        return Ok(());
    }
    shell.notifier.show(notice).await.map_err(|error| ApiError::Refused(error.to_string()))
}

#[tauri::command]
async fn show_quick_chat(shell: State<'_, Shell>, bot_id: String) -> Answer {
    let _ = shell.actions.send(Action::QuickChat(bot_id));
    Ok(())
}

#[tauri::command]
async fn hide_quick_chat(window: WebviewWindow) -> Answer {
    let _ = window.hide();
    Ok(())
}

#[tauri::command]
async fn open_main(window: WebviewWindow, shell: State<'_, Shell>, bot_id: String) -> Answer {
    let _ = window.hide();
    let _ = shell.actions.send(Action::Main(Some(bot_id)));
    Ok(())
}

#[derive(Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
enum Agentd {
    Connecting,
    Connected { url: String },
    Unavailable { reason: String },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    agentd: Agentd,
    shortcut: Shortcut,
    tray_shown: bool,
    notifications: Option<String>,
    hyprland: Option<Report>,
}

#[tauri::command]
async fn desktop_status(shell: State<'_, Shell>) -> Answer<Status> {
    let agentd = match &*shell.client.link().borrow() {
        Link::Connecting => Agentd::Connecting,
        Link::Connected(endpoint) => Agentd::Connected { url: endpoint.url.clone() },
        Link::Unavailable(reason) => Agentd::Unavailable { reason: reason.clone() },
    };
    let layout = shell.desktop.borrow().layout;
    let hyprland = async {
        match &shell.hyprland {
            Some(hyprland) => Some(hyprland.report(layout).await),
            None => None,
        }
    };
    let (notifications, hyprland) = tokio::join!(shell.notifier.server(), hyprland);
    let shortcut = shell.shortcut.borrow().clone();
    let tray_shown = *shell.tray.borrow();
    Ok(Status { agentd, shortcut, tray_shown, notifications, hyprland })
}
