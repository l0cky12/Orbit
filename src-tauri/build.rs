const COMMANDS: &[&str] = &[
    "cancel_login",
    "decide",
    "desktop_status",
    "follow",
    "forget_bot",
    "hide_quick_chat",
    "load_documents",
    "login_status",
    "looking_at",
    "notify",
    "open_main",
    "provider_overview",
    "remove_document",
    "reset_conversations",
    "save_document",
    "send_message",
    "show_quick_chat",
    "start_login",
    "stop_turn",
    "submit_login_code",
    "sync_desktop",
];

fn main() {
    let manifest = tauri_build::AppManifest::new().commands(COMMANDS);
    let attributes = tauri_build::Attributes::new().app_manifest(manifest);
    tauri_build::try_build(attributes).expect("the Tauri build step failed");
}
