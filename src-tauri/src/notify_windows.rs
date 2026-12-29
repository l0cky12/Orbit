use serde::Deserialize;
use tauri_winrt_notification::{Sound, Toast};
use tokio::sync::mpsc;
use winreg::{RegKey, enums::HKEY_CURRENT_USER};

use crate::desktop::Action;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    pub thread_id: String,
    title: String,
    body: String,
    sound: bool,
}

pub struct Notifier {
    app_id: String,
    actions: mpsc::UnboundedSender<Action>,
}

impl Notifier {
    pub fn new(app_id: String, actions: mpsc::UnboundedSender<Action>) -> Self {
        Self { app_id, actions }
    }

    fn register(&self) -> std::io::Result<()> {
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = user.create_subkey(format!(r"Software\Classes\AppUserModelId\{}", self.app_id))?;
        if key.get_value::<String, _>("DisplayName").is_err() {
            key.set_value("DisplayName", &crate::NAME)?;
        }
        Ok(())
    }

    pub async fn server(&self) -> Option<String> {
        self.register().ok().map(|()| "Windows".to_owned())
    }

    pub async fn show(&self, notice: Notice) -> std::io::Result<()> {
        self.register()?;
        let actions = self.actions.clone();
        Toast::new(&self.app_id)
            .title(&notice.title)
            .text1(&notice.body)
            .sound(notice.sound.then_some(Sound::IM))
            .on_activated(move |_| {
                let _ = actions.send(Action::Main(Some(notice.thread_id.clone())));
                Ok(())
            })
            .show()
            .map_err(|error| std::io::Error::other(error.to_string()))
    }
}
