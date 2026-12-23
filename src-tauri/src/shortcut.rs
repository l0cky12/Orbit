use ashpd::{
    AppID,
    desktop::{
        CreateSessionOptions,
        global_shortcuts::{GlobalShortcuts, NewShortcut},
    },
};
use futures_util::StreamExt;
use serde::Serialize;
use tokio::sync::{mpsc, watch};

use crate::desktop::{Action, Desktop};

const ID: &str = "quick-chat";

/// The state of the shortcut that the desktop portal holds for Orbit.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Shortcut {
    Off,
    Asking,
    Bound { trigger: String },
    Unavailable { reason: String },
}

/// Holds the Quick Chat shortcut while the setting is on.
pub async fn run(
    app_id: String,
    mut desktop: watch::Receiver<Desktop>,
    actions: mpsc::UnboundedSender<Action>,
    state: watch::Sender<Shortcut>,
) {
    register_app(&app_id).await;
    loop {
        if desktop.wait_for(|desktop| desktop.shortcut).await.is_err() {
            return;
        }
        state.send_replace(Shortcut::Asking);
        let switched_off = async {
            let _ = desktop.wait_for(|desktop| !desktop.shortcut).await;
        };
        if let Err(reason) = hold(switched_off, &actions, &state).await {
            state.send_replace(Shortcut::Unavailable { reason: reason.to_owned() });
            if desktop.wait_for(|desktop| !desktop.shortcut).await.is_err() {
                return;
            }
        }
        state.send_replace(Shortcut::Off);
    }
}

/// Tells the portal which app this is. A portal refuses this until the app is installed
/// with a desktop file, and the shortcut can still work without it.
async fn register_app(app_id: &str) {
    let registered = match AppID::try_from(app_id) {
        Ok(id) => ashpd::register_host_app(id).await,
        Err(error) => Err(error),
    };
    if let Err(error) = registered {
        eprintln!("orbit: the desktop portal did not register the app: {error}");
    }
}

async fn hold(
    switched_off: impl Future<Output = ()>,
    actions: &mpsc::UnboundedSender<Action>,
    state: &watch::Sender<Shortcut>,
) -> Result<(), &'static str> {
    let portal = GlobalShortcuts::new().await.map_err(|error| {
        eprintln!("orbit: no GlobalShortcuts portal: {error}");
        "This desktop cannot register it. Bind a key to orbit --quick-chat instead."
    })?;
    listen(&portal, switched_off, actions, state).await.map_err(|error| {
        eprintln!("orbit: the desktop portal did not keep the shortcut: {error}");
        "The desktop did not register it"
    })
}

async fn listen(
    portal: &GlobalShortcuts,
    switched_off: impl Future<Output = ()>,
    actions: &mpsc::UnboundedSender<Action>,
    state: &watch::Sender<Shortcut>,
) -> ashpd::Result<()> {
    let session = portal.create_session(CreateSessionOptions::default()).await?;
    let kept = async {
        let mut presses = portal.receive_activated().await?;
        let mut changes = portal.receive_shortcuts_changed().await?;
        let wanted = NewShortcut::new(ID, "Open Quick Chat").preferred_trigger("LOGO+space");
        let bound = portal.bind_shortcuts(&session, &[wanted], None, Default::default()).await?.response()?;
        let publish = |trigger: Option<&str>| {
            state.send_replace(Shortcut::Bound { trigger: trigger.unwrap_or_default().to_owned() });
        };
        publish(bound.shortcuts().iter().find(|shortcut| shortcut.id() == ID).map(|shortcut| shortcut.trigger_description()));
        loop {
            tokio::select! {
                Some(press) = presses.next() => {
                    if press.shortcut_id() == ID {
                        let _ = actions.send(Action::ToggleQuickChat);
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
    let _ = session.close().await;
    held
}
