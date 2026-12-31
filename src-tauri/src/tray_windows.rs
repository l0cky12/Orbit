use tauri::{
    AppHandle,
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
};
use tokio::sync::{mpsc, watch};

use crate::{
    NAME,
    agentd::Link,
    desktop::{Action, Desktop, Layout},
};

fn action(id: &str) -> Option<Action> {
    match id {
        "quick" => Some(Action::ToggleQuickChat),
        "point" => Some(Action::TogglePointAndChat),
        "main" => Some(Action::Main(None)),
        "quit" => Some(Action::Quit),
        _ => id
            .strip_prefix("ask:")
            .map(|bot| Action::QuickChat(bot.into()))
            .or_else(|| id.strip_prefix("open:").map(|bot| Action::Main(Some(bot.into())))),
    }
}

fn menu(app: &AppHandle, desktop: &Desktop, status: &str) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    let item = |id: &str, label: &str| MenuItem::with_id(app, id, label.replace('&', "&&"), true, None::<&str>);
    menu.append(&MenuItem::new(app, status.replace('&', "&&"), false, None::<&str>)?)?;
    for bot in desktop.bots.iter().filter(|bot| bot.waiting || bot.unread) {
        let verb = if bot.waiting { "Answer" } else { "Read" };
        menu.append(&item(&format!("open:{}", bot.id), &format!("{verb} {}", bot.name))?)?;
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    if matches!(desktop.layout, Layout::Palette | Layout::Card) || desktop.bots.is_empty() {
        menu.append(&item("quick", "Quick Chat")?)?;
    } else {
        let ask = Submenu::new(app, "Ask", true)?;
        for bot in &desktop.bots {
            let chat = item(&format!("ask:{}", bot.id), &bot.name)?;
            if desktop.layout == Layout::Strip {
                ask.append(&chat)?;
            } else {
                menu.append(&chat)?;
            }
        }
        if desktop.layout == Layout::Strip {
            menu.append(&ask)?;
        }
    }
    menu.append(&item("point", "Point & Chat")?)?;
    menu.append(&item("main", &format!("Open {NAME}"))?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&item("quit", &format!("Quit {NAME}"))?)?;
    Ok(menu)
}

pub async fn run(
    app: AppHandle,
    mut desktop: watch::Receiver<Desktop>,
    mut link: watch::Receiver<Link>,
    actions: mpsc::UnboundedSender<Action>,
    shown: watch::Sender<bool>,
) {
    let mut icon: Option<TrayIcon> = None;
    loop {
        let next = desktop.borrow_and_update().clone();
        let status = match &*link.borrow_and_update() {
            Link::Connected(_) => "agentd: connected".to_owned(),
            Link::Connecting => "agentd: connecting".to_owned(),
            Link::Unavailable(reason) => format!("agentd: not connected. {reason}"),
        };
        let visible = *shown.borrow();
        let mut update = || -> tauri::Result<()> {
            if !next.tray {
                if visible && let Some(tray) = &icon {
                    tray.set_visible(false)?;
                    shown.send_replace(false);
                }
                return Ok(());
            }
            let menu = menu(&app, &next, &status)?;
            let tip = next
                .bots
                .iter()
                .find(|bot| bot.waiting || bot.unread)
                .map(|bot| format!("{NAME}: {} {}", bot.name, if bot.waiting { "needs approval" } else { "has unread replies" }))
                .unwrap_or_else(|| format!("{NAME}: {status}"));
            if let Some(tray) = &icon {
                tray.set_menu(Some(menu))?;
                tray.set_tooltip(Some(tip))?;
                if !visible {
                    tray.set_visible(true)?;
                }
            } else {
                let clicks = actions.clone();
                let choices = actions.clone();
                let settings = desktop.clone();
                icon = Some(
                    TrayIconBuilder::new()
                        .icon(if crate::NIGHTLY {
                            tauri::include_image!("icons/nightly/tray.png")
                        } else {
                            tauri::include_image!("icons/tray.png")
                        })
                        .tooltip(tip)
                        .menu(&menu)
                        .show_menu_on_left_click(false)
                        .on_menu_event(move |_, event| {
                            if let Some(action) = action(event.id().as_ref()) {
                                let _ = choices.send(action);
                            }
                        })
                        .on_tray_icon_event(move |_, event| {
                            if matches!(event, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) {
                                let action =
                                    if settings.borrow().layout == Layout::Strip { Action::Main(None) } else { Action::ToggleQuickChat };
                                let _ = clicks.send(action);
                            }
                        })
                        .build(&app)?,
                );
            }
            if !visible {
                shown.send_replace(true);
            }
            Ok(())
        };
        if let Err(error) = update() {
            crate::journal::error("the tray could not be updated", &error);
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

#[test]
fn tray_actions_preserve_bot_ids() {
    assert_eq!(action("ask:a:b"), Some(Action::QuickChat("a:b".into())));
    assert_eq!(action("open:quit"), Some(Action::Main(Some("quit".into()))));
    assert_eq!(action("other"), None);
}
