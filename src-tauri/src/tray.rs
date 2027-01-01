use std::sync::{
    OnceLock,
    atomic::{AtomicBool, Ordering},
};

use ksni::{
    Handle, Icon, MenuItem, OfflineReason, Status, ToolTip, Tray, TrayMethods,
    menu::{StandardItem, SubMenu},
};
use tokio::sync::{mpsc, watch};

use crate::{
    agentd::Link,
    desktop::{Action, BotLine, Desktop, Layout},
};

type Actions = mpsc::UnboundedSender<Action>;

const LONGEST_NOTE: usize = 100;

enum Daemon {
    Connected,
    Offline(String),
}

impl From<&Link> for Daemon {
    fn from(link: &Link) -> Self {
        match link {
            Link::Connected(_) => Self::Connected,
            Link::Connecting => Self::Offline("agentd: connecting".into()),
            Link::Unavailable(reason) => {
                Self::Offline(format!("agentd: not connected. {}", reason.strip_prefix("agentd: ").unwrap_or(reason)))
            }
        }
    }
}

impl Daemon {
    fn label(&self) -> &str {
        match self {
            Self::Connected => "agentd: connected",
            Self::Offline(label) => label,
        }
    }
}

struct SkydockedTray {
    desktop: Desktop,
    daemon: Daemon,
    actions: Actions,
    shown: watch::Sender<bool>,
    was_offline: AtomicBool,
}

impl SkydockedTray {
    fn item(label: impl Into<String>, action: Action) -> MenuItem<Self> {
        StandardItem {
            label: label.into().replace('_', "__"),
            activate: Box::new(move |tray: &mut Self| tray.send(action.clone())),
            ..Default::default()
        }
        .into()
    }

    fn note(text: &str) -> MenuItem<Self> {
        let mut label: String = text.chars().take(LONGEST_NOTE).collect();
        if label.len() < text.len() {
            label.push('…');
        }
        StandardItem { label: label.replace('_', "__"), enabled: false, ..Default::default() }.into()
    }

    fn send(&self, action: Action) {
        let _ = self.actions.send(action);
    }

    /// The tray library reports a missing bar while the icon starts, but it never reports a bar that was already there.
    fn started(&mut self) {
        if !*self.was_offline.get_mut() {
            self.shown.send_replace(true);
        }
    }

    fn alerts(&self) -> impl Iterator<Item = MenuItem<Self>> {
        let jump = |verb, bot: &BotLine| Self::item(format!("{verb} {}", bot.name), Action::Main(Some(bot.id.clone())));
        let bots = &self.desktop.bots;
        waiting(bots).map(move |bot| jump("Answer", bot)).chain(unread(bots).map(move |bot| jump("Read", bot)))
    }

    fn summary(&self) -> String {
        let bots = &self.desktop.bots;
        alert_summary(bots)
            .or_else(|| bots.iter().find(|bot| !bot.status.is_empty()).map(|bot| format!("{}: {}", bot.name, bot.status)))
            .unwrap_or_else(|| "All quiet".into())
    }

    fn chats(&self) -> impl Iterator<Item = MenuItem<Self>> {
        self.desktop.bots.iter().map(|bot| Self::item(&bot.name, Action::QuickChat(bot.id.clone())))
    }
}

fn icon() -> Vec<Icon> {
    static ICON: OnceLock<Icon> = OnceLock::new();
    let icon = ICON.get_or_init(|| {
        let image = tauri::include_image!("icons/tray.png");
        let data = image.rgba().as_chunks::<4>().0.iter().flat_map(|[red, green, blue, alpha]| [*alpha, *red, *green, *blue]).collect();
        Icon { width: image.width().cast_signed(), height: image.height().cast_signed(), data }
    });
    vec![icon.clone()]
}

impl Tray for SkydockedTray {
    fn id(&self) -> String {
        "orbit".into()
    }

    fn title(&self) -> String {
        "Skydocked".into()
    }

    fn icon_pixmap(&self) -> Vec<Icon> {
        icon()
    }

    fn attention_icon_pixmap(&self) -> Vec<Icon> {
        icon()
    }

    fn status(&self) -> Status {
        if waiting(&self.desktop.bots).next().is_some() { Status::NeedsAttention } else { Status::Active }
    }

    fn tool_tip(&self) -> ToolTip {
        let description = match &self.daemon {
            Daemon::Connected => self.summary(),
            Daemon::Offline(label) => label.clone(),
        };
        ToolTip { title: "Skydocked".into(), description, ..Default::default() }
    }

    fn activate(&mut self, _x: i32, _y: i32) {
        self.send(match self.desktop.layout {
            Layout::Strip => Action::Main(None),
            Layout::Palette | Layout::Panel | Layout::Card => Action::ToggleQuickChat,
        });
    }

    fn menu(&self) -> Vec<MenuItem<Self>> {
        let quick_chat = || Self::item("Quick Chat", Action::ToggleQuickChat);
        let mut menu = vec![Self::note(self.daemon.label())];
        if let Some(alerts) = alert_summary(&self.desktop.bots) {
            menu.push(Self::note(&alerts));
            menu.extend(self.alerts());
        } else if self.desktop.layout == Layout::Card && matches!(self.daemon, Daemon::Connected) {
            menu.push(Self::note(&self.summary()));
        }
        menu.push(MenuItem::Separator);
        match self.desktop.layout {
            Layout::Palette | Layout::Card => menu.push(quick_chat()),
            Layout::Panel => {
                menu.extend(self.chats());
                menu.push(MenuItem::Separator);
            }
            Layout::Strip => menu.push(SubMenu { label: "Ask".into(), submenu: self.chats().collect(), ..Default::default() }.into()),
        }
        menu.push(Self::item("Point & Chat", Action::TogglePointAndChat));
        menu.push(Self::item("Open Skydocked", Action::Main(None)));
        menu.push(MenuItem::Separator);
        menu.push(Self::item("Quit Skydocked", Action::Quit));
        menu
    }

    fn watcher_online(&self) {
        self.shown.send_replace(true);
    }

    fn watcher_offline(&self, _reason: OfflineReason) -> bool {
        self.was_offline.store(true, Ordering::Relaxed);
        self.shown.send_replace(false);
        true
    }
}

fn waiting(bots: &[BotLine]) -> impl Iterator<Item = &BotLine> {
    bots.iter().filter(|bot| bot.waiting)
}

fn unread(bots: &[BotLine]) -> impl Iterator<Item = &BotLine> {
    bots.iter().filter(|bot| bot.unread && !bot.waiting)
}

fn alert_summary(bots: &[BotLine]) -> Option<String> {
    let waiting = match waiting(bots).collect::<Vec<_>>().as_slice() {
        [] => None,
        [bot] => Some(format!("{} needs your approval", bot.name)),
        bots => Some(format!("{} Bots need your approval", bots.len())),
    };
    let unread = match unread(bots).collect::<Vec<_>>().as_slice() {
        [] => None,
        [bot] => Some(format!("{} has unread replies", bot.name)),
        bots => Some(format!("{} Bots have unread replies", bots.len())),
    };
    match (waiting, unread) {
        (Some(waiting), Some(unread)) => Some(format!("{waiting}, {unread}")),
        (waiting, unread) => waiting.or(unread),
    }
}

pub async fn run(mut desktop: watch::Receiver<Desktop>, mut link: watch::Receiver<Link>, actions: Actions, shown: watch::Sender<bool>) {
    let mut handle: Option<Handle<SkydockedTray>> = None;
    loop {
        let next = desktop.borrow_and_update().clone();
        let daemon = Daemon::from(&*link.borrow_and_update());
        match &handle {
            Some(tray) if next.tray => {
                tray.update(|tray| {
                    tray.desktop = next;
                    tray.daemon = daemon;
                })
                .await;
            }
            Some(tray) => {
                tray.shutdown().await;
                shown.send_replace(false);
                handle = None;
            }
            None if next.tray => {
                let tray =
                    SkydockedTray { desktop: next, daemon, actions: actions.clone(), shown: shown.clone(), was_offline: false.into() };
                match tray.assume_sni_available(true).spawn().await {
                    Ok(tray) => {
                        tray.update(SkydockedTray::started).await;
                        handle = Some(tray);
                    }
                    Err(error) => crate::journal::error("there is no tray icon", &error),
                }
            }
            None => {}
        }
        let changed = tokio::select! {
            changed = desktop.changed() => changed,
            changed = link.changed() => changed,
        };
        if changed.is_err() {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LAYOUTS: [Layout; 4] = [Layout::Palette, Layout::Panel, Layout::Card, Layout::Strip];

    fn bot(id: &str, name: &str) -> BotLine {
        BotLine { id: id.into(), name: name.into(), status: String::new(), waiting: false, unread: false }
    }

    fn quiet() -> Vec<BotLine> {
        vec![bot("pip", "Pip"), BotLine { status: "Thinking".into(), ..bot("quill", "Quill_2") }]
    }

    fn alerting() -> Vec<BotLine> {
        vec![
            BotLine { waiting: true, unread: true, ..bot("pip", "Pip") },
            BotLine { unread: true, ..bot("quill", "Quill_2") },
            BotLine { unread: true, ..bot("sage", "Sage") },
        ]
    }

    fn tray(layout: Layout, daemon: Daemon, bots: Vec<BotLine>) -> (SkydockedTray, mpsc::UnboundedReceiver<Action>) {
        let (actions, sent) = mpsc::unbounded_channel();
        let desktop = Desktop { layout, tray: true, shortcut: false, bots };
        (SkydockedTray { desktop, daemon, actions, shown: watch::Sender::new(false), was_offline: false.into() }, sent)
    }

    fn labels(items: &[MenuItem<SkydockedTray>]) -> Vec<String> {
        items
            .iter()
            .flat_map(|item| match item {
                MenuItem::Standard(item) if item.enabled => vec![item.label.clone()],
                MenuItem::Standard(item) => vec![format!("({})", item.label)],
                MenuItem::SubMenu(menu) => labels(&menu.submenu).into_iter().map(|label| format!("{} > {label}", menu.label)).collect(),
                MenuItem::Separator => vec!["---".into()],
                _ => vec![],
            })
            .collect()
    }

    fn unavailable(reason: &str) -> Daemon {
        Daemon::from(&Link::Unavailable(reason.into()))
    }

    fn assert_menu(layout: Layout, daemon: Daemon, bots: Vec<BotLine>, top: &[&str]) {
        let names = bots.iter().map(|bot| bot.name.replace('_', "__"));
        let own: Vec<String> = match layout {
            Layout::Palette | Layout::Card => vec!["Quick Chat".into()],
            Layout::Panel => names.chain(["---".into()]).collect(),
            Layout::Strip => names.map(|name| format!("Ask > {name}")).collect(),
        };
        let own: Vec<&str> = own.iter().map(String::as_str).collect();
        let expected = [top, &["---"], &own, &["Point & Chat", "Open Skydocked", "---", "Quit Skydocked"]].concat();
        assert_eq!(labels(&tray(layout, daemon, bots).0.menu()), expected, "{layout:?}");
    }

    #[test]
    fn every_layout_shows_a_connected_daemon() {
        for layout in LAYOUTS {
            let top: &[&str] =
                if layout == Layout::Card { &["(agentd: connected)", "(Quill__2: Thinking)"] } else { &["(agentd: connected)"] };
            assert_menu(layout, Daemon::Connected, quiet(), top);
        }
    }

    #[test]
    fn every_layout_shows_why_the_daemon_is_not_connected() {
        for layout in LAYOUTS {
            assert_menu(layout, Daemon::from(&Link::Connecting), quiet(), &["(agentd: connecting)"]);
            assert_menu(layout, unavailable("agentd is not running"), quiet(), &["(agentd: not connected. agentd is not running)"]);
            assert_menu(
                layout,
                unavailable("agentd: cannot read config.json"),
                quiet(),
                &["(agentd: not connected. cannot read config.json)"],
            );
        }
    }

    #[test]
    fn every_layout_lists_each_bot_with_an_alert_once() {
        let alerts = ["(Pip needs your approval, 2 Bots have unread replies)", "Answer Pip", "Read Quill__2", "Read Sage"];
        for layout in LAYOUTS {
            assert_menu(layout, Daemon::Connected, alerting(), &[&["(agentd: connected)"], &alerts[..]].concat());
            assert_menu(layout, unavailable("It stopped"), alerting(), &[&["(agentd: not connected. It stopped)"], &alerts[..]].concat());
        }
    }

    #[test]
    fn an_alert_opens_its_bot_in_the_main_window() {
        for layout in LAYOUTS {
            let (mut tray, mut sent) = tray(layout, Daemon::Connected, alerting());
            for item in tray.menu() {
                if let MenuItem::Standard(item) = item
                    && (item.label.starts_with("Answer") || item.label.starts_with("Read"))
                {
                    (item.activate)(&mut tray);
                }
            }
            for id in ["pip", "quill", "sage"] {
                assert_eq!(sent.try_recv().unwrap(), Action::Main(Some(id.into())));
            }
            assert!(sent.try_recv().is_err());
        }
    }

    #[test]
    fn a_long_reason_is_cut_in_the_menu_and_whole_in_the_tooltip() {
        let reason = "é".repeat(200);
        let (tray, _sent) = tray(Layout::Palette, unavailable(&reason), quiet());
        let shown = &labels(&tray.menu())[0];
        assert!(shown.ends_with("é…)"));
        assert_eq!(shown.chars().count(), LONGEST_NOTE + "(…)".chars().count());
        assert!(tray.tool_tip().description.ends_with(&reason));
    }

    #[test]
    fn a_click_opens_quick_chat_or_the_main_window() {
        for (layout, expected) in [(Layout::Palette, Action::ToggleQuickChat), (Layout::Strip, Action::Main(None))] {
            let (mut tray, mut sent) = tray(layout, Daemon::Connected, quiet());
            tray.activate(0, 0);
            assert_eq!(sent.try_recv().unwrap(), expected);
        }
    }

    #[test]
    fn only_a_waiting_bot_asks_for_attention() {
        assert!(matches!(tray(Layout::Card, Daemon::Connected, alerting()).0.status(), Status::NeedsAttention));
        let unread = vec![BotLine { unread: true, ..bot("sage", "Sage") }];
        let (tray, _sent) = tray(Layout::Card, Daemon::Connected, unread);
        assert!(matches!(tray.status(), Status::Active));
        assert_eq!(tray.tool_tip().description, "Sage has unread replies");
    }

    #[test]
    fn a_tray_counts_as_shown_only_once_a_bar_shows_it() {
        let shown = |tray: &SkydockedTray| *tray.shown.borrow();
        let (mut with_bar, _sent) = tray(Layout::Palette, Daemon::Connected, quiet());
        assert!(!shown(&with_bar), "while it starts");
        with_bar.started();
        assert!(shown(&with_bar));

        let (mut without_bar, _sent) = tray(Layout::Palette, Daemon::Connected, quiet());
        assert!(without_bar.watcher_offline(OfflineReason::No), "it waits for a bar");
        without_bar.started();
        assert!(!shown(&without_bar));
        without_bar.watcher_online();
        assert!(shown(&without_bar));

        let (mut late_bar, _sent) = tray(Layout::Palette, Daemon::Connected, quiet());
        late_bar.watcher_offline(OfflineReason::No);
        late_bar.watcher_online();
        late_bar.started();
        assert!(shown(&late_bar), "a bar that came before the start ended");
    }
}
