use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};

use futures_util::StreamExt;
use serde::Deserialize;
use tokio::{
    sync::{OnceCell, mpsc},
    time::timeout,
};
use zbus::Variant;

use crate::desktop::Action;

const ANSWER_WITHIN: Duration = Duration::from_secs(2);

#[zbus::proxy(
    interface = "org.freedesktop.Notifications",
    default_service = "org.freedesktop.Notifications",
    default_path = "/org/freedesktop/Notifications"
)]
trait Notifications {
    #[allow(clippy::too_many_arguments)]
    fn notify(
        &self,
        app_name: &str,
        replaces_id: u32,
        app_icon: &str,
        summary: &str,
        body: &str,
        actions: &[&str],
        hints: HashMap<&str, Variant<'_>>,
        expire_timeout: i32,
    ) -> zbus::Result<u32>;

    fn get_server_information(&self) -> zbus::Result<(String, String, String, String)>;

    #[zbus(signal)]
    fn action_invoked(&self, id: u32, action_key: String) -> zbus::Result<()>;

    #[zbus(signal)]
    fn notification_closed(&self, id: u32, reason: u32) -> zbus::Result<()>;
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    pub bot_id: String,
    title: String,
    body: String,
    sound: bool,
}

struct Shown {
    id: u32,
    /// A closed notification keeps its id for a click that arrives late, but it cannot be replaced.
    closed: bool,
}

/// Shows notifications through the Freedesktop interface.
/// Each Bot has at most one, and a click on it opens that Bot.
pub struct Notifier {
    app_id: String,
    actions: mpsc::UnboundedSender<Action>,
    proxy: OnceCell<NotificationsProxy<'static>>,
    shown: Arc<Mutex<HashMap<String, Shown>>>,
}

impl Notifier {
    pub fn new(app_id: String, actions: mpsc::UnboundedSender<Action>) -> Self {
        Self { app_id, actions, proxy: OnceCell::new(), shown: Default::default() }
    }

    async fn proxy(&self) -> zbus::Result<&NotificationsProxy<'static>> {
        self.proxy
            .get_or_try_init(async || {
                let proxy = NotificationsProxy::new(&zbus::Connection::session().await?).await?;
                let mut clicks = proxy.receive_action_invoked().await?;
                let mut closings = proxy.receive_notification_closed().await?;
                let mut servers = proxy.inner().receive_owner_changed().await?;
                let (shown, actions) = (self.shown.clone(), self.actions.clone());
                tokio::spawn(async move {
                    loop {
                        tokio::select! {
                            Some(click) = clicks.next() => {
                                let Ok(click) = click.args() else { continue };
                                let bot = shown.lock().unwrap().iter().find(|(_, shown)| shown.id == click.id).map(|(bot, _)| bot.clone());
                                if let Some(bot) = bot {
                                    let _ = actions.send(Action::Main(Some(bot)));
                                }
                            }
                            Some(closing) = closings.next() => {
                                let Ok(closing) = closing.args() else { continue };
                                shown.lock().unwrap().values_mut().filter(|shown| shown.id == closing.id).for_each(|shown| shown.closed = true);
                            }
                            // A new notification server counts its ids from the start.
                            Some(_) = servers.next() => shown.lock().unwrap().clear(),
                            else => return,
                        }
                    }
                });
                Ok(proxy)
            })
            .await
    }

    /// The name of the program that shows notifications, if one answers.
    pub async fn server(&self) -> Option<String> {
        let ask = async { self.proxy().await?.get_server_information().await };
        timeout(ANSWER_WITHIN, ask).await.ok()?.ok().map(|(name, ..)| name)
    }

    pub async fn show(&self, notice: Notice) -> zbus::Result<()> {
        let sound =
            if notice.sound { ("sound-name", Variant::from("message-new-instant")) } else { ("suppress-sound", Variant::from(true)) };
        let hints = HashMap::from([("desktop-entry", Variant::from(self.app_id.as_str())), ("image-data", picture()), sound]);
        let replaces = self.shown.lock().unwrap().get(&notice.bot_id).filter(|shown| !shown.closed).map_or(0, |shown| shown.id);
        let body = notice.body.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
        let ask = async { self.proxy().await?.notify("Orbit", replaces, "", &notice.title, &body, &["default", "Open"], hints, -1).await };
        let late = |_| zbus::Error::Failure("the notification server did not answer".to_owned());
        let id = timeout(ANSWER_WITHIN, ask).await.map_err(late)??;
        self.shown.lock().unwrap().insert(notice.bot_id, Shown { id, closed: false });
        Ok(())
    }
}

fn picture() -> Variant<'static> {
    let image = tauri::include_image!("icons/tray.png");
    let (width, height) = (image.width().cast_signed(), image.height().cast_signed());
    Variant::from((width, height, width * 4, true, 8, 4, image.rgba().to_vec()))
}
