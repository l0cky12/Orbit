const COMMANDS: &[&str] = &[
    "cancel_login",
    "create_routine",
    "create_skill",
    "decide",
    "decide_run",
    "delete_provider_key",
    "delete_routine",
    "delete_skill",
    "desktop_status",
    "follow",
    "follow_routines",
    "follow_run",
    "forget_bot",
    "hide_quick_chat",
    "list_skills",
    "load_documents",
    "load_skill",
    "login_status",
    "looking_at",
    "notify",
    "open_main",
    "provider_overview",
    "remove_document",
    "reset_conversations",
    "run_routine",
    "save_document",
    "save_provider_key",
    "save_skill",
    "send_message",
    "show_quick_chat",
    "start_login",
    "stop_run",
    "stop_turn",
    "submit_login_code",
    "sync_desktop",
    "update_routine",
];

fn main() {
    let manifest = tauri_build::AppManifest::new().commands(COMMANDS);
    let attributes = tauri_build::Attributes::new().app_manifest(manifest);
    tauri_build::try_build(attributes).expect("the Tauri build step failed");
}
