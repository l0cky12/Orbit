use tauri::{
    WebviewWindowBuilder,
    ipc::{CallbackFn, InvokeBody},
    test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder},
    webview::InvokeRequest,
};

#[tauri::command]
fn list_skills() -> &'static str {
    "the skills"
}

#[tauri::command]
fn delete_skill() {}

#[tauri::command]
fn act_on_skill_packs() -> &'static str {
    "pack decision"
}

#[tauri::command]
fn set_obsidian_skills() -> &'static str {
    "changed"
}

#[tauri::command]
fn create_suggested_routine() -> &'static str {
    "created"
}

#[tauri::command]
fn routine_read_access() -> &'static str {
    "reviewed"
}

#[tauri::command]
fn set_google_sharing() -> &'static str {
    "shared"
}

#[tauri::command]
fn google_sharing() -> &'static str {
    "read"
}

fn call(window: &str, command: &str) -> Result<String, String> {
    let app = mock_builder()
        .invoke_handler(tauri::generate_handler![
            list_skills,
            delete_skill,
            act_on_skill_packs,
            set_obsidian_skills,
            create_suggested_routine,
            routine_read_access,
            set_google_sharing,
            google_sharing
        ])
        .build(tauri::generate_context!())
        .unwrap();
    let window = WebviewWindowBuilder::<MockRuntime, _>::new(&app, window, Default::default()).build().unwrap();
    let request = InvokeRequest {
        cmd: command.into(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" }.parse().unwrap(),
        body: InvokeBody::default(),
        headers: Default::default(),
        invoke_key: INVOKE_KEY.to_owned(),
    };
    get_ipc_response(&window, request).map(|answer| answer.deserialize().unwrap()).map_err(|error| error.as_str().unwrap().to_owned())
}

#[test]
fn both_windows_with_a_composer_may_list_the_skills() {
    for window in ["main", "quick-chat"] {
        assert_eq!(call(window, "list_skills").as_deref(), Ok("the skills"), "{window}");
    }
}

#[test]
fn quick_chat_may_not_delete_a_skill() {
    let refusal = call("quick-chat", "delete_skill").unwrap_err();
    assert!(refusal.contains("not allowed"), "{refusal}");
}

#[test]
fn only_the_main_window_can_approve_a_pack() {
    assert_eq!(call("main", "act_on_skill_packs").as_deref(), Ok("pack decision"));
    for window in ["quick-chat", "point-and-chat"] {
        let refusal = call(window, "act_on_skill_packs").unwrap_err();
        assert!(refusal.contains("not allowed"), "{window}: {refusal}");
    }
}

#[test]
fn only_main_can_change_the_obsidian_bundle() {
    assert_eq!(call("main", "set_obsidian_skills").as_deref(), Ok("changed"));
    assert!(call("quick-chat", "set_obsidian_skills").unwrap_err().contains("not allowed"));
}

#[test]
fn only_main_can_create_or_renew_a_reviewed_google_read() {
    for (command, result) in [("create_suggested_routine", "created"), ("routine_read_access", "reviewed")] {
        assert_eq!(call("main", command).as_deref(), Ok(result));
        assert!(call("quick-chat", command).unwrap_err().contains("not allowed"));
    }
}

#[test]
fn only_main_can_read_or_change_who_receives_google_data() {
    for (command, result) in [("google_sharing", "read"), ("set_google_sharing", "shared")] {
        assert_eq!(call("main", command).as_deref(), Ok(result));
        for window in ["quick-chat", "point-and-chat"] {
            assert!(call(window, command).unwrap_err().contains("not allowed"), "{window}: {command}");
        }
    }
}
