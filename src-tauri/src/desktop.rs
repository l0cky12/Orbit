use serde::Deserialize;

/// The Quick Chat and tray variants that a person can choose between.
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
}

/// What the main window tells the shell about its settings and Bots.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
pub struct Desktop {
    pub layout: Layout,
    pub tray: bool,
    pub shortcut: bool,
    pub bots: Vec<BotLine>,
}

/// What a person asked for outside the windows, for example in the tray menu.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Action {
    ToggleQuickChat,
    QuickChat(String),
    Main(Option<String>),
    Quit,
}
