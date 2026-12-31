use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tokio::sync::{mpsc, watch};

use crate::desktop::{Action, Desktop};

const QUICK: &str = "Ctrl+Alt+Space";
const POINT: &str = "Ctrl+Alt+Shift+Space";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Shortcut {
    Off,
    Asking,
    Bound { trigger: String },
    Unavailable { reason: String },
}

pub async fn run(
    app: AppHandle,
    mut desktop: watch::Receiver<Desktop>,
    actions: mpsc::UnboundedSender<Action>,
    state: watch::Sender<Shortcut>,
) {
    let keys = app.global_shortcut();
    while desktop.wait_for(|d| d.shortcut).await.is_ok() {
        state.send_replace(Shortcut::Asking);
        let mut registered = Vec::new();
        let mut status = Shortcut::Bound { trigger: QUICK.into() };
        let mut wanted = vec![(QUICK, Action::ToggleQuickChat), (POINT, Action::TogglePointAndChat)];
        if crate::NIGHTLY {
            wanted.clear();
            status = Shortcut::Unavailable { reason: "Skydocked Nightly leaves the shortcuts to Skydocked.".into() };
        }
        for (key, action) in wanted {
            let actions = actions.clone();
            if let Err(error) = keys.on_shortcut(key, move |_, _, press| {
                if press.state == ShortcutState::Pressed {
                    let _ = actions.send(action.clone());
                }
            }) {
                status = Shortcut::Unavailable { reason: format!("Windows could not register {key}. {error}") };
                break;
            }
            registered.push(key);
        }
        let bound = matches!(status, Shortcut::Bound { .. });
        state.send_replace(status);
        if bound {
            let _ = desktop.wait_for(|d| !d.shortcut).await;
        }
        for key in registered {
            if let Err(error) = keys.unregister(key) {
                crate::journal::error("a shortcut could not be released", &error);
            }
        }
        if !bound {
            let _ = desktop.wait_for(|d| !d.shortcut).await;
        }
        state.send_replace(Shortcut::Off);
    }
}
