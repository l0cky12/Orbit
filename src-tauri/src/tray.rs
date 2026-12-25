use std::sync::{
    OnceLock,
    atomic::{AtomicBool, Ordering},
};

use ksni::{
    Handle, Icon, MenuItem, OfflineReason, Status, ToolTip, Tray, TrayMethods,
    menu::{StandardItem, SubMenu},
};
use tokio::sync::{mpsc, watch};

use crate::desktop::{Action, BotLine, Desktop, Layout};

type Actions = mpsc::UnboundedSender<Action>;

struct OrbitTray {
    desktop: Desktop,
    actions: Actions,
    shown: watch::Sender<bool>,
    was_offline: AtomicBool,
}

impl OrbitTray {
    fn item(label: impl Into<String>, action: Action) -> MenuItem<Self> {
        StandardItem {
            label: label.into().replace('_', "__"),
            activate: Box::new(move |tray: &mut Self| tray.send(action.clone())),
            ..Default::default()
        }
        .into()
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

    fn waiting(&self) -> impl Iterator<Item = &BotLine> {
        self.desktop.bots.iter().filter(|bot| bot.waiting)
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

impl Tray for OrbitTray {
    fn id(&self) -> String {
        "orbit".into()
    }

    fn title(&self) -> String {
        "Orbit".into()
    }

    fn icon_pixmap(&self) -> Vec<Icon> {
        icon()
    }

    fn attention_icon_pixmap(&self) -> Vec<Icon> {
        icon()
    }

    fn status(&self) -> Status {
        if self.waiting().next().is_some() { Status::NeedsAttention } else { Status::Active }
    }

    fn tool_tip(&self) -> ToolTip {
        ToolTip { title: "Orbit".into(), description: summary(&self.desktop.bots), ..Default::default() }
    }

    fn activate(&mut self, _x: i32, _y: i32) {
        self.send(match self.desktop.layout {
            Layout::Strip => Action::Main(None),
            Layout::Palette | Layout::Panel | Layout::Card => Action::ToggleQuickChat,
        });
    }

    fn menu(&self) -> Vec<MenuItem<Self>> {
        let quick_chat = || Self::item("Quick Chat", Action::ToggleQuickChat);
        let mut menu = Vec::new();
        match self.desktop.layout {
            Layout::Palette => menu.push(quick_chat()),
            Layout::Panel => {
                menu.extend(self.chats());
                menu.push(MenuItem::Separator);
            }
            Layout::Card => {
                menu.push(StandardItem { label: summary(&self.desktop.bots), enabled: false, ..Default::default() }.into());
                menu.extend(self.waiting().map(|bot| Self::item(format!("Answer {}", bot.name), Action::Main(Some(bot.id.clone())))));
                menu.push(MenuItem::Separator);
                menu.push(quick_chat());
            }
            Layout::Strip => menu.push(SubMenu { label: "Ask".into(), submenu: self.chats().collect(), ..Default::default() }.into()),
        }
        menu.push(Self::item("Point & Chat", Action::TogglePointAndChat));
        menu.push(Self::item("Open Orbit", Action::Main(None)));
        menu.push(MenuItem::Separator);
        menu.push(Self::item("Quit Orbit", Action::Quit));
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

fn summary(bots: &[BotLine]) -> String {
    match bots.iter().filter(|bot| bot.waiting).collect::<Vec<_>>().as_slice() {
        [] => {
            bots.iter().find(|bot| !bot.status.is_empty()).map_or_else(|| "All quiet".into(), |bot| format!("{}: {}", bot.name, bot.status))
        }
        [bot] => format!("{} needs your approval", bot.name),
        waiting => format!("{} Bots need your approval", waiting.len()),
    }
}

pub async fn run(mut desktop: watch::Receiver<Desktop>, actions: Actions, shown: watch::Sender<bool>) {
    let mut handle: Option<Handle<OrbitTray>> = None;
    loop {
        let next = desktop.borrow_and_update().clone();
        match &handle {
            Some(tray) if next.tray => {
                tray.update(|tray| tray.desktop = next).await;
            }
            Some(tray) => {
                tray.shutdown().await;
                shown.send_replace(false);
                handle = None;
            }
            None if next.tray => {
                let tray = OrbitTray { desktop: next, actions: actions.clone(), shown: shown.clone(), was_offline: false.into() };
                match tray.assume_sni_available(true).spawn().await {
                    Ok(tray) => {
                        tray.update(OrbitTray::started).await;
                        handle = Some(tray);
                    }
                    Err(error) => eprintln!("orbit: no tray icon: {error}"),
                }
            }
            None => {}
        }
        if desktop.changed().await.is_err() {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tray(layout: Layout, waiting: bool) -> (OrbitTray, mpsc::UnboundedReceiver<Action>) {
        let (actions, sent) = mpsc::unbounded_channel();
        let bots = vec![
            BotLine { id: "pip".into(), name: "Pip".into(), status: String::new(), waiting },
            BotLine { id: "quill".into(), name: "Quill_2".into(), status: "Thinking".into(), waiting: false },
        ];
        let desktop = Desktop { layout, tray: true, shortcut: false, bots };
        (OrbitTray { desktop, actions, shown: watch::Sender::new(false), was_offline: false.into() }, sent)
    }

    fn labels(items: &[MenuItem<OrbitTray>]) -> Vec<String> {
        items
            .iter()
            .flat_map(|item| match item {
                MenuItem::Standard(item) => vec![item.label.clone()],
                MenuItem::SubMenu(menu) => labels(&menu.submenu).into_iter().map(|label| format!("{} > {label}", menu.label)).collect(),
                _ => vec![],
            })
            .collect()
    }

    #[test]
    fn each_layout_has_its_own_menu() {
        let menu = |layout| labels(&tray(layout, true).0.menu());
        assert_eq!(menu(Layout::Palette), ["Quick Chat", "Point & Chat", "Open Orbit", "Quit Orbit"]);
        assert_eq!(menu(Layout::Panel), ["Pip", "Quill__2", "Point & Chat", "Open Orbit", "Quit Orbit"]);
        assert_eq!(menu(Layout::Card), ["Pip needs your approval", "Answer Pip", "Quick Chat", "Point & Chat", "Open Orbit", "Quit Orbit"]);
        assert_eq!(menu(Layout::Strip), ["Ask > Pip", "Ask > Quill__2", "Point & Chat", "Open Orbit", "Quit Orbit"]);
    }

    #[test]
    fn a_click_opens_quick_chat_or_the_main_window() {
        for (layout, expected) in [(Layout::Palette, Action::ToggleQuickChat), (Layout::Strip, Action::Main(None))] {
            let (mut tray, mut sent) = tray(layout, false);
            tray.activate(0, 0);
            assert_eq!(sent.try_recv().unwrap(), expected);
        }
    }

    #[test]
    fn a_waiting_bot_asks_for_attention() {
        assert!(matches!(tray(Layout::Card, true).0.status(), Status::NeedsAttention));
        let (tray, _sent) = tray(Layout::Card, false);
        assert!(matches!(tray.status(), Status::Active));
        assert_eq!(tray.tool_tip().description, "Quill_2: Thinking");
    }

    #[test]
    fn a_tray_counts_as_shown_only_once_a_bar_shows_it() {
        let shown = |tray: &OrbitTray| *tray.shown.borrow();
        let (mut with_bar, _sent) = tray(Layout::Palette, false);
        assert!(!shown(&with_bar), "while it starts");
        with_bar.started();
        assert!(shown(&with_bar));

        let (mut without_bar, _sent) = tray(Layout::Palette, false);
        assert!(without_bar.watcher_offline(OfflineReason::No), "it waits for a bar");
        without_bar.started();
        assert!(!shown(&without_bar));
        without_bar.watcher_online();
        assert!(shown(&without_bar));

        let (mut late_bar, _sent) = tray(Layout::Palette, false);
        late_bar.watcher_offline(OfflineReason::No);
        late_bar.watcher_online();
        late_bar.started();
        assert!(shown(&late_bar), "a bar that came before the start ended");
    }
}
