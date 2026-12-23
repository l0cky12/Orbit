use std::{collections::HashMap, sync::Mutex, time::Duration};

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
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    pub bot_id: String,
    title: String,
    body: String,
    sound: bool,
}

/// Shows notifications through the Freedesktop interface.
/// Each Bot has at most one, and a click on it opens that Bot.
pub struct Notifier {
    app_id: String,
    actions: mpsc::UnboundedSender<Action>,
    proxy: OnceCell<NotificationsProxy<'static>>,
    shown: std::sync::Arc<Mutex<HashMap<String, u32>>>,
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
                let (shown, actions) = (self.shown.clone(), self.actions.clone());
                tokio::spawn(async move {
                    while let Some(click) = clicks.next().await {
                        let Ok(click) = click.args() else { continue };
                        let bot = shown.lock().unwrap().iter().find(|(_, id)| **id == click.id).map(|(bot, _)| bot.clone());
                        if let Some(bot) = bot {
                            let _ = actions.send(Action::Main(Some(bot)));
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
        let replaces = self.shown.lock().unwrap().get(&notice.bot_id).copied().unwrap_or(0);
        let body = notice.body.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
        let id = self.proxy().await?.notify("Orbit", replaces, "", &notice.title, &body, &["default", "Open"], hints, -1).await?;
        self.shown.lock().unwrap().insert(notice.bot_id, id);
        Ok(())
    }
}

fn picture() -> Variant<'static> {
    let image = tauri::include_image!("icons/tray.png");
    let (width, height) = (image.width().cast_signed(), image.height().cast_signed());
    Variant::from((width, height, width * 4, true, 8, 4, image.rgba().to_vec()))
}
