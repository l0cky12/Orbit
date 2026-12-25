use serde::Deserialize;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Layout {
    #[default]
    Palette,
    Panel,
    Card,
    Strip,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct BotLine {
    pub id: String,
    pub name: String,
    pub status: String,
    pub waiting: bool,
    pub unread: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
pub struct Desktop {
    pub layout: Layout,
    pub tray: bool,
    pub shortcut: bool,
    pub bots: Vec<BotLine>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Action {
    ToggleQuickChat,
    QuickChat(String),
    TogglePointAndChat,
    AtLogin,
    Main(Option<String>),
    ProviderSettings,
    Quit,
}
