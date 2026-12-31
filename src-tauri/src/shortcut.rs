use std::time::Duration;

use ashpd::{
    AppID,
    desktop::{
        CreateSessionOptions,
        global_shortcuts::{GlobalShortcuts, NewShortcut},
    },
};
use futures_util::StreamExt;
use serde::Serialize;
use tokio::{
    sync::{mpsc, watch},
    time::timeout,
};

use crate::desktop::{Action, Desktop};

const ID: &str = "quick-chat";
const POINT_AND_CHAT_ID: &str = "point-and-chat";
const ANSWER_WITHIN: Duration = Duration::from_secs(10);

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Shortcut {
    Off,
    Asking,
    Bound { trigger: String },
    Unavailable { reason: String },
}

pub async fn run(
    app_id: String,
    mut desktop: watch::Receiver<Desktop>,
    actions: mpsc::UnboundedSender<Action>,
    state: watch::Sender<Shortcut>,
) {
    let refused = if register_app(&app_id).await {
        "The desktop did not register it."
    } else {
        "The desktop did not register it. It may need Skydocked to be installed with a desktop file."
    };
    loop {
        if desktop.wait_for(|desktop| desktop.shortcut).await.is_err() {
            return;
        }
        state.send_replace(Shortcut::Asking);
        let switched_off = async {
            let _ = desktop.wait_for(|desktop| !desktop.shortcut).await;
        };
        if let Err(problem) = hold(switched_off, &actions, &state, refused).await {
            state.send_replace(Shortcut::Unavailable { reason: format!("{problem} Bind a key to skydocked --quick-chat instead.") });
            if desktop.wait_for(|desktop| !desktop.shortcut).await.is_err() {
                return;
            }
        }
        state.send_replace(Shortcut::Off);
    }
}

/// A portal refuses this until the app is installed with a desktop file.
async fn register_app(app_id: &str) -> bool {
    let registered = match AppID::try_from(app_id) {
        Ok(id) => in_time(ashpd::register_host_app(id)).await,
        Err(error) => Err(error),
    };
    registered.inspect_err(|error| crate::journal::error("the desktop portal did not register the app", error)).is_ok()
}

async fn in_time<T>(answer: impl Future<Output = ashpd::Result<T>>) -> ashpd::Result<T> {
    timeout(ANSWER_WITHIN, answer).await.unwrap_or(Err(ashpd::Error::NoResponse))
}

async fn hold(
    switched_off: impl Future<Output = ()>,
    actions: &mpsc::UnboundedSender<Action>,
    state: &watch::Sender<Shortcut>,
    refused: &'static str,
) -> Result<(), &'static str> {
    let portal = in_time(GlobalShortcuts::new()).await.map_err(|error| {
        crate::journal::error("there is no portal for shortcuts", &error);
        "This desktop cannot register it."
    })?;
    listen(&portal, switched_off, actions, state).await.map_err(|error| {
        crate::journal::error("the desktop portal did not keep the shortcut", &error);
        refused
    })
}

fn action_of(id: &str) -> Option<Action> {
    match id {
        ID => Some(Action::ToggleQuickChat),
        POINT_AND_CHAT_ID => Some(Action::TogglePointAndChat),
        _ => None,
    }
}

async fn listen(
    portal: &GlobalShortcuts,
    switched_off: impl Future<Output = ()>,
    actions: &mpsc::UnboundedSender<Action>,
    state: &watch::Sender<Shortcut>,
) -> ashpd::Result<()> {
    let session = in_time(portal.create_session(CreateSessionOptions::default())).await?;
    let kept = async {
        let mut presses = portal.receive_activated().await?;
        let mut changes = portal.receive_shortcuts_changed().await?;
        let wanted = [
            NewShortcut::new(ID, "Open Quick Chat").preferred_trigger("LOGO+space"),
            NewShortcut::new(POINT_AND_CHAT_ID, "Ask about the screen").preferred_trigger("LOGO+SHIFT+space"),
        ];
        let bound = portal.bind_shortcuts(&session, &wanted, None, Default::default()).await?.response()?;
        let publish = |trigger: Option<&str>| {
            state.send_replace(Shortcut::Bound { trigger: trigger.unwrap_or_default().to_owned() });
        };
        publish(bound.shortcuts().iter().find(|shortcut| shortcut.id() == ID).map(|shortcut| shortcut.trigger_description()));
        loop {
            tokio::select! {
                Some(press) = presses.next() => {
                    if let Some(action) = action_of(press.shortcut_id()) {
                        let _ = actions.send(action);
                    }
                }
                Some(change) = changes.next() => {
                    publish(change.shortcuts().iter().find(|shortcut| shortcut.id() == ID).map(|shortcut| shortcut.trigger_description()));
                }
                else => return Err(ashpd::Error::NoResponse),
            }
        }
    };
    let held = tokio::select! {
        () = switched_off => Ok(()),
        held = kept => held,
    };
    let _ = in_time(session.close()).await;
    held
}
