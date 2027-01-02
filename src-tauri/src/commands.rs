use std::{
    collections::{BTreeMap, HashMap},
    path::PathBuf,
};

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{
    AppHandle, Manager, State, WebviewWindow, Wry, async_runtime,
    ipc::{Channel, Invoke, InvokeBody, InvokeResponseBody, Request, Response},
};

use crate::{
    Shell,
    accounts::{Accounts, Current, Opened},
    agentd::{self, ApiError, Decision, Link, Message},
    boxes::{BoxConnection, BoxHost, BoxNetwork, Detection, Placement, ReviewedTarget},
    browser::{BrowserAction, BrowserView, SiteLogins},
    byo_boxes::{Cloud, CloudBoxConnection},
    cloud::CloudView,
    connectors::{CliSignIn, Connector, ConnectorOverview},
    desktop::{Action, Desktop},
    draft_cards::{Draft, DraftCard},
    follow::{Update, follow as follow_bot, follow_run as follow_one_run},
    google::GoogleOverview,
    hardware::{self, Hardware},
    home::{Profile, ProfileBot},
    library::{FilePreview, LibraryFiles, VideoThumbnail, downloads_folder},
    link_preview::PreviewAnswer,
    meetings::RecordingAction,
    memories::{Memory, NewMemory},
    multi_agent::Action as TeamAction,
    notify::Notice,
    pages::{Format, Page, PageFile, Share, Theme},
    point_and_chat::{self, Question, Region},
    policies::{HistoryFormat, Rule, ToolRule},
    providers::{AccountAnswer, ApiProvider, Install, LocalAi, LocalAiRun, Login, LoginMethod, NewAgent, Overview, Selection},
    reports::{self, Facts, Sent},
    routine_suggestions::{ReadAccess, Settings as SuggestionSettings, Suggested, SuggestionDraft},
    routines::{Listing, RoutineChange, Run, Schedule},
    search::Found,
    settings_vault::{ImportPreview, KeyTest, LoginCode, Saved, VaultOverview},
    shortcut::Shortcut,
    sign_in::App,
    skills::{PackAction, PulledSkills, Skill, SkillList, SkillReview, SkillText},
    slack::SlackOverview,
    speech::SpeechProvider,
    spoken::{PlaybackProvider, Preparation, Transcript},
    subscriptions::Followed,
    triggers::{EventLog, TestResult},
    updater::{self, Offer, Problem, Progress, ReleaseChannel},
    voice::{
        self, CallEvent, Engine,
        downloads::{self, Adopted},
        microphones::Microphone,
    },
    voice_calls::{NewCall, Turn},
    windows::{self, QUICK_CHAT},
};

type Answer<T = ()> = Result<T, ApiError>;

pub fn handler() -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        act_in_browser,
        act_on_cloud,
        act_on_skill_packs,
        add_agent,
        manage_agent,
        add_connector,
        add_dictionary_words,
        add_memory,
        add_slack_trigger,
        add_vault_entry,
        adopt_model,
        answer_vault_form,
        ask_about_screen,
        assign_box,
        attach_box_host,
        back_up_vault,
        begin_recording,
        box_overview,
        box_placement,
        browser_setup,
        bug_report_status,
        bug_reporting_enabled,
        byo_clouds,
        calendar_review,
        cancel_connector_login,
        cancel_dictation,
        cancel_download,
        cancel_google_login,
        cancel_install,
        cancel_kokoro,
        cancel_kokoro_speech,
        cancel_login,
        capture_again,
        captured_picture,
        captured_region,
        change_skill_access,
        check_connector,
        cached_update,
        check_for_update,
        check_sandbox,
        claim_recording,
        clean_transcript,
        cloud_view,
        collect_diagnostics,
        connect_box,
        connect_cloud_box,
        connect_slack,
        connector_cli_login,
        connector_overview,
        create_cloud_box,
        create_routine,
        create_suggested_routine,
        create_skill,
        debug_logging,
        decide,
        decide_run,
        delete_cloud_token,
        delete_library_file,
        delete_memory,
        delete_provider_key,
        delete_routine,
        dismiss_routine_suggestion,
        delete_site_login,
        delete_skill,
        delete_speech_key,
        delete_vault_entry,
        desktop_status,
        destroy_box,
        destroy_cloud_box,
        detach_box_host,
        detect_hardware,
        discard_draft_card,
        follow_up_draft_card,
        dismiss_point_and_chat,
        download_bot_template,
        download_update,
        download_model,
        draft_card,
        export_approvals,
        export_page,
        finish_connector_login,
        finish_dictation,
        finish_google_login,
        finish_microphone_test,
        follow,
        follow_browser,
        follow_routines,
        follow_run,
        recordings,
        unfollow,
        forget_bot,
        generate_avatar,
        google_overview,
        hide_quick_chat,
        home_login,
        home_sync_status,
        home_sync,
        home_history,
        home_disconnect,
        home_repair_sync,
        home_move_follow_ups,
        home_logout,
        home_profile,
        home_switch,
        home_revision,
        home_status,
        hosted_voices,
        import_to_vault,
        install_kokoro,
        install_status,
        install_update,
        installed_version,
        kokoro_installed,
        prepare_cleanup,
        prepare_kokoro,
        library_document,
        library_video_thumbnail,
        list_dictionary,
        list_library_files,
        list_memories,
        list_microphones,
        list_pulled_skills,
        list_site_logins,
        list_skills,
        get_permissions,
        set_permissions,
        list_tool_rules,
        load_documents,
        load_pulled_skill,
        load_skill,
        log_event,
        login_status,
        looking_at,
        make_memory_private,
        multi_agent,
        mute_voice_call,
        prepare_voice_call,
        problem_report,
        release_voice_call,
        notify,
        open_main,
        open_page,
        open_provider_settings,
        open_session,
        preview_library_file,
        preview_link,
        preview_vault_import,
        provider_account,
        provider_overview,
        reconnect_connector,
        refresh_pulled_skills,
        remove_agent,
        remove_connector,
        remove_connector_account,
        remove_dictionary_word,
        remove_document,
        remove_google_account,
        undo_share,
        uninstall_google_app,
        remove_kokoro,
        remove_slack_trigger,
        remove_slack_workspace,
        reset_conversations,
        restore_vault,
        rotate_hook_secret,
        routine_read_access,
        routine_suggestion_settings,
        run_routine,
        save_attachment,
        save_cloud_token,
        save_document,
        save_draft_card,
        review_draft_card,
        review_skipped,
        save_home_profile,
        save_library_file,
        save_provider_key,
        save_site_login,
        save_skill,
        save_speech_key,
        search_messages,
        send_draft_card,
        send_message,
        chat_follow_ups,
        chat_reminders,
        claim_reminders,
        set_routine_suggestion_settings,
        rename_google_account,
        report_facts,
        set_debug_logging,
        set_google_default,
        set_obsidian_skills,
        set_open_at_login,
        set_slack_delivery,
        set_tool_rule,
        settle_question_card,
        share_page,
        show_point_and_chat,
        show_quick_chat,
        slack_overview,
        speak_kokoro,
        speech_providers,
        start_box,
        start_cloud_box,
        start_computer_use,
        stop_computer_use,
        open_user_browser,
        start_connector_login,
        start_dictation,
        start_google_login,
        start_install,
        start_login,
        start_microphone_test,
        start_voice_call,
        stop_box,
        stop_cloud_box,
        stop_run,
        stop_turn,
        stop_voice_call,
        submit_bug_report,
        submit_login_code,
        sync_desktop,
        synthesize_speech,
        test_trigger,
        test_vault_key,
        trace_memories,
        trigger_events,
        suggest_routine,
        update_connector,
        update_routine,
        update_slack_trigger,
        update_vault_entry,
        vault_code,
        home_capabilities,
        home_vault,
        vault_overview,
        set_vault_lock,
        voice_preflight,
        voice_sample,
        voice_status,
        open_voice_call,
        take_call_turn,
        end_voice_call,
        call_report,
        cancel_local_ai,
        check_box_host,
        connect_bot_screen,
        box_network,
        discover_box_hosts,
        follow_voice_call,
        local_ai,
        provision_box,
        set_default_box,
        set_up_local_ai,
        stream_speech,
        weekly_usage,
        usage_limits,
        change_usage_limits,
    ]
}

#[tauri::command]
fn home_status(current: Current) -> Value {
    json!(current.status())
}

#[tauri::command]
async fn home_login(
    current: Current,
    server: String,
    email: String,
    password: String,
    r#move: bool,
    remote: Option<bool>,
    bots: Vec<ProfileBot>,
) -> Result<(), String> {
    if r#move || remote.unwrap_or(false) {
        current.login_remote(&server, &email, &password, r#move, bots).await
    } else {
        current.login(&server, &email, &password).await
    }
}

#[tauri::command]
fn home_sync_status(current: Current) -> Result<Value, String> {
    current.sync_status()
}

#[tauri::command]
async fn home_sync(current: Current, session: String, snapshot: Option<crate::home::Snapshot>) -> Result<crate::home::Snapshot, String> {
    current.sync(&session, snapshot).await
}

#[tauri::command]
async fn home_history(current: Current, session: String, change: Option<crate::home::History>) -> Result<crate::home::History, String> {
    current.history(&session, change).await
}

#[tauri::command]
async fn home_repair_sync(current: Current) -> Result<(), String> {
    current.repair_sync().await
}

#[tauri::command]
async fn home_disconnect(current: Current, session: String) -> Result<(), String> {
    current.disconnect_sync(&session).await
}

#[tauri::command]
async fn home_move_follow_ups<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    current: Current,
    cancel: Option<crate::home::ReviewedMessage>,
) -> Result<Value, String> {
    if window.label() != windows::MAIN {
        return Err("Review queued messages in the main Skydocked window.".into());
    }
    current.move_follow_ups(cancel).await
}

#[tauri::command]
async fn home_logout(current: Current) -> Result<(), String> {
    current.logout().await
}

/// Opens the account that `home_login` or `home_logout` saved, in the same window.
#[tauri::command]
async fn home_switch(window: WebviewWindow, shell: State<'_, Shell>, accounts: State<'_, Accounts>) -> Result<(), String> {
    crate::computer_use::stop();
    let number = accounts.switch().await.map_err(|error| error.to_string())?;
    shell.desktop.send_modify(|desktop| desktop.bots.clear());
    for label in [QUICK_CHAT, windows::POINT_AND_CHAT] {
        if let Some(other) = window.get_webview_window(label) {
            let _ = other.destroy();
        }
    }
    windows::show_account(&window, number).map_err(|error| error.to_string())
}

#[tauri::command]
async fn generate_avatar(current: Current, prompt: String) -> Answer<Value> {
    current
        .client
        .call_within(std::time::Duration::from_secs(130), reqwest::Method::POST, "/v1/home/avatar", Some(json!({ "prompt": prompt })))
        .await
}

#[tauri::command]
async fn home_profile(window: WebviewWindow, current: Current) -> Result<Profile, String> {
    if window.label() == windows::MAIN { current.client.home_profile().await } else { current.client.read_profile().await }
}

#[tauri::command]
async fn home_revision(current: Current) -> Result<u64, String> {
    current.client.home_revision().await
}

#[tauri::command]
async fn save_home_profile(current: Current, revision: u64, bots: Vec<ProfileBot>) -> Result<Profile, String> {
    current.client.save_home_profile(revision, bots).await
}

#[tauri::command]
async fn download_bot_template(id: String) -> Result<Value, String> {
    crate::bot_templates::download(&id).await
}

#[tauri::command]
async fn load_documents(current: Current) -> Answer<crate::store::LoadedDocuments> {
    Ok(current.documents.load_for_window()?)
}

#[tauri::command]
async fn save_document(current: Current, key: String, text: String) -> Answer {
    Ok(current.documents.save(&key, &text)?)
}

#[tauri::command]
async fn remove_document(current: Current, key: String) -> Answer {
    Ok(current.documents.remove(&key)?)
}

fn begin(window: &WebviewWindow, current: &Opened, followed: Followed, work: impl Future<Output = ()> + Send + 'static) -> String {
    current.follows.begin(window.label(), followed, work)
}

#[tauri::command]
fn unfollow(window: WebviewWindow, current: Current, subscription: String) {
    current.follows.stop(window.label(), Some(&subscription));
}

fn decision(allow: bool) -> Decision {
    if allow { Decision::Approve } else { Decision::Deny }
}

#[tauri::command]
fn follow(window: WebviewWindow, current: Current, bot_id: String, updates: Channel<Update>) -> String {
    let client = current.client.clone();
    begin(&window, &current, Followed::Bot(bot_id.clone()), async move {
        follow_bot(&client, &bot_id, |update| drop(updates.send(update))).await;
    })
}

#[tauri::command]
async fn follow_routines(window: WebviewWindow, current: Current, updates: Channel<Listing>) -> Answer {
    let client = current.client.clone();
    begin(&window, &current, Followed::Routines, async move {
        client.follow_routines(|listing| drop(updates.send(listing))).await;
    });
    Ok(())
}

#[tauri::command]
async fn follow_browser(window: WebviewWindow, current: Current, bot_id: Option<String>, views: Channel<BrowserView>) -> Answer {
    let client = current.client.clone();
    begin(&window, &current, Followed::Browser, async move {
        if let Some(bot) = bot_id {
            client.follow_browser(&bot, |view| drop(views.send(view))).await;
        }
    });
    Ok(())
}

macro_rules! client_commands {
    ($($name:ident($($arg:ident: $ty:ty),*) -> $result:ty => $method:ident($($value:expr),*);)*) => {
        $(
            #[tauri::command]
            async fn $name(current: Current, $($arg: $ty),*) -> $result {
                current.client.$method($($value),*).await
            }
        )*
    };
}

client_commands! {
    act_in_browser(bot_id: String, page: Option<String>, action: BrowserAction) -> Answer =>
        act_in_browser(&bot_id, page.as_deref(), &action);
    browser_setup(install: bool) -> Answer<Value> => browser_setup(install);
    list_site_logins() -> Answer<SiteLogins> => site_logins();
    save_site_login(site: String, username: String, password: String) -> Answer => save_site_login(&site, &username, &password);
    delete_site_login(site: String) -> Answer => delete_site_login(&site);
}

#[tauri::command]
fn follow_run(window: WebviewWindow, current: Current, session_id: String, updates: Channel<Update>) -> String {
    let client = current.client.clone();
    begin(&window, &current, Followed::Run(session_id.clone()), async move {
        follow_one_run(&client, &session_id, |update| drop(updates.send(update))).await;
    })
}

client_commands! {
    create_routine(bot_id: String, routine: RoutineChange) -> Answer<String> => create_routine(&bot_id, &routine);
    routine_read_access(routine_id: String, review: Option<String>) -> Answer<ReadAccess> => routine_read_access(&routine_id, review.as_deref());
    routine_suggestion_settings() -> Answer<Option<SuggestionSettings>> => routine_suggestion_settings();
    set_routine_suggestion_settings(enabled: bool, reset_dismissals: Option<bool>) -> Answer<SuggestionSettings> =>
        set_routine_suggestion_settings(enabled, reset_dismissals.unwrap_or(false));
    suggest_routine(bot_id: String, session_id: String, turn_id: String, timezone: String, count: Option<bool>) -> Answer<Option<Suggested>> =>
        suggest_routine(&bot_id, &session_id, &turn_id, &timezone, count.unwrap_or(false));
    dismiss_routine_suggestion(bot_id: String, session_id: String, offer_id: String) -> Answer =>
        dismiss_routine_suggestion(&bot_id, &session_id, &offer_id);
    create_suggested_routine(bot_id: String, session_id: String, offer_id: String, draft: SuggestionDraft) -> Answer<String> =>
        create_suggested_routine(&bot_id, &session_id, &offer_id, &draft);
    update_routine(routine_id: String, change: RoutineChange) -> Answer => update_routine(&routine_id, &change);
    delete_routine(routine_id: String, base_updated_at: Option<String>) -> Answer =>
        delete_routine(&routine_id, base_updated_at.as_deref());
    run_routine(routine_id: String) -> Answer<Run> => run_routine(&routine_id);
    review_skipped(routine_id: String, through: u64) -> Answer => review_skipped(&routine_id, through);
    trigger_events(routine_id: String) -> Answer<EventLog> => trigger_events(&routine_id);
    rotate_hook_secret(routine_id: String) -> Answer<String> => rotate_hook_secret(&routine_id);
    test_trigger(schedule: Schedule, routine_id: Option<String>) -> Answer<Vec<TestResult>> =>
        test_trigger(&schedule, routine_id.as_deref());
    list_memories(query: String) -> Answer<Vec<Memory>> => memories(&query);
    add_memory(memory: NewMemory, is_import: bool) -> Answer<Memory> => add_memory(&memory, is_import);
    trace_memories() -> Answer<Value> => trace_memories();
    make_memory_private(memory_id: u64) -> Answer => make_memory_private(memory_id);
    undo_share(bot_id: String, call_id: String) -> Answer<Memory> => undo_share(&bot_id, &call_id);
    delete_memory(memory_id: u64) -> Answer => delete_memory(memory_id);
    list_dictionary() -> Answer<Vec<String>> => dictionary();
    add_dictionary_words(words: Vec<String>) -> Answer<Vec<String>> => add_words(&words);
    remove_dictionary_word(word: String) -> Answer => remove_word(&word);
    clean_transcript(spoken: Transcript) -> Answer<String> => clean_transcript(&spoken);
    prepare_cleanup(cleanup: Preparation) -> Answer => prepare_cleanup(&cleanup);
}

#[tauri::command]
async fn synthesize_speech(current: Current, provider: PlaybackProvider, voice: String, text: String) -> Answer<Response> {
    current.client.speech(provider, &voice, &text).await.map(Response::new)
}

#[tauri::command]
async fn voice_sample(current: Current, provider: PlaybackProvider, voice: String) -> Answer<Response> {
    current.client.voice_sample(provider, &voice).await.map(Response::new)
}

client_commands! {
    search_messages(query: String, bot_ids: Vec<String>) -> Answer<Found> => search_messages(&query, &bot_ids);
    get_permissions() -> Answer<Value> => get_permissions();
    set_permissions(permissions: Value) -> Answer<Value> => set_permissions(permissions);
    list_tool_rules() -> Answer<Vec<ToolRule>> => tool_rules();
    set_tool_rule(name: String, rule: Option<Rule>) -> Answer => set_tool_rule(&name, rule);
    export_approvals(format: HistoryFormat) -> Answer<String> => export_approvals(format);
    list_library_files() -> Answer<LibraryFiles> => library_files();
    library_video_thumbnail(path: String) -> Answer<VideoThumbnail> => library_video_thumbnail(&path);
    preview_library_file(path: String) -> Answer<FilePreview> => preview_library_file(&path);
    preview_link(url: String) -> Answer<PreviewAnswer> => link_preview(&url);
    open_page(page_id: String, version: Option<u32>, theme: Theme) -> Answer<Page> => page(&page_id, version, theme);
    export_page(page_id: String, version: u32, format: Format) -> Answer<PageFile> => export_page(&page_id, version, format);
    share_page(page_id: String, is_shared: bool) -> Answer<Option<Share>> => share_page(&page_id, is_shared);
}

client_commands! {
    draft_card(id: String) -> Answer<DraftCard> => draft_card(&id);
    follow_up_draft_card(id: String, action: Value) -> Answer<DraftCard> => follow_up_draft_card(&id, action);
    save_draft_card(id: String, changes: BTreeMap<String, String>, revision: u64) -> Answer<DraftCard> => save_draft_card(&id, &changes, revision);
    review_draft_card(id: String, draft: Draft, revision: u64) -> Answer<DraftCard> => review_draft_card(&id, &draft, revision);
    send_draft_card(id: String, draft: Draft, revision: u64) -> Answer<DraftCard> => send_draft_card(&id, &draft, revision);
    discard_draft_card(id: String, revision: u64) -> Answer<DraftCard> => discard_draft_card(&id, revision);
}

#[tauri::command]
async fn library_document(current: Current, path: String) -> Answer<Response> {
    current.client.library_document(&path).await.map(Response::new)
}

#[tauri::command]
async fn save_library_file(app: AppHandle, current: Current, path: String) -> Answer<PathBuf> {
    let downloads = downloads_folder(app.path().download_dir().ok(), app.path().home_dir().ok())?;
    current.client.save_library_file(&path, &downloads).await
}

#[cfg(target_os = "linux")]
#[derive(serde::Deserialize)]
struct Picker {
    index: usize,
    batch: Option<crate::attachments::Batch>,
}

#[tauri::command]
async fn save_attachment(window: WebviewWindow, current: Current, request: Request<'_>) -> Answer<String> {
    let name = request
        .headers()
        .get("x-attachment-name")
        .and_then(|value| percent_encoding::percent_decode(value.as_bytes()).decode_utf8().ok())
        .filter(|name| !name.is_empty())
        .ok_or_else(|| ApiError::Refused("Missing or invalid attachment name.".into()))?;
    let InvokeBody::Raw(data) = request.body() else {
        return Err(ApiError::Refused("Expected attachment bytes.".into()));
    };
    #[cfg(target_os = "linux")]
    if let Some(picker) = request.headers().get("x-picker").and_then(|value| serde_json::from_slice::<Picker>(value.as_bytes()).ok())
        && window.label() == windows::MAIN
        && let Some(workspace) = current.client.local_workspace()
    {
        let path = crate::attachments::picker::selected(&window, picker.index).await;
        let bytes = data.clone();
        let filename = name.to_string();
        let saved = tokio::task::spawn_blocking(move || {
            crate::attachments::picker::save(&workspace, path.as_deref(), &filename, &bytes, picker.batch.as_ref())
        })
        .await
        .map_err(|error| ApiError::Storage(error.to_string()))?;
        if let Some(result) = saved {
            return result;
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = window;
    current.client.save_attachment(&name, data).await
}

client_commands! {
    delete_library_file(path: String) -> Answer => delete_library_file(&path);
    stop_run(session_id: String, turn_id: String) -> Answer => stop_run(&session_id, &turn_id);
    decide_run(session_id: String, call_id: String, allow: bool) -> Answer => decide_run(&session_id, &call_id, decision(allow));
    recordings(action: RecordingAction) -> Answer<Value> => recordings(action);
    multi_agent(action: TeamAction) -> Answer<Value> => multi_agent(action);
    open_session(bot_id: String, bot_name: String) -> Answer => open_session(&bot_id, &bot_name);
}

#[tauri::command]
async fn voice_preflight(current: Current, selection: Option<Selection>, voice_call: agentd::VoiceCall) -> Answer {
    let mut body = serde_json::json!({ "voiceCall": voice_call });
    if let Some(model) = selection {
        body["selection"] = serde_json::json!(model);
    }
    // Loading a local model can take the full minute allowed by agentd.
    let path = "/v1/voice/preflight";
    if matches!(voice_call, agentd::VoiceCall::Offline) {
        return current.client.call_within(std::time::Duration::from_secs(65), reqwest::Method::POST, path, Some(body)).await.map(drop);
    }
    current.client.call(reqwest::Method::POST, path, Some(body)).await.map(drop)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn send_message(
    current: Current,
    bot_id: String,
    bot_name: String,
    turn_id: String,
    text: String,
    selection: Option<Selection>,
    instructions: String,
    voice_call: Option<agentd::VoiceCall>,
    skill: Option<String>,
    reply_to: Option<String>,
) -> Answer {
    let message =
        Message { turn_id: &turn_id, text: &text, selection: selection.as_ref(), instructions: &instructions, skill: skill.as_deref() };
    match voice_call {
        Some(mode) => current.client.send_with_voice(&bot_id, &bot_name, &message, Some(mode)).await,
        None => current.client.post_message(&bot_id, &bot_name, &message, None, Some(reply_to.as_deref().unwrap_or_default())).await,
    }
}

#[tauri::command]
async fn chat_reminders(current: Current, bot_id: String, action: Value) -> Answer<Value> {
    let session = current.client.session_of(&bot_id)?;
    let path = agentd::path_of(&["sessions", &session, "reminders"]);
    let body = json!({ "bot": bot_id, "action": action });
    let result = current.client.call(reqwest::Method::POST, &path, Some(body)).await?;
    if current.client.session_of(&bot_id)? != session {
        return Err(ApiError::Refused("This conversation changed. Open it again.".into()));
    }
    Ok(result)
}

#[tauri::command]
async fn claim_reminders(current: Current) -> Answer<Value> {
    current.client.call(reqwest::Method::POST, "/v1/reminders/claim", Some(json!({}))).await
}

#[tauri::command]
async fn chat_follow_ups(
    current: Current,
    bot_id: String,
    session_id: Option<String>,
    action: agentd::FollowUpAction,
) -> Answer<Option<Value>> {
    current.client.chat_follow_ups(&bot_id, session_id.as_deref(), action).await
}

client_commands! {
    weekly_usage(start: String, end: String) -> Answer<Value> => weekly_usage(&start, &end);
    usage_limits() -> Answer<Value> => usage_limits();
    change_usage_limits(change: Value) -> Answer<Value> => change_usage_limits(change);
    provider_account(provider: String, action: Value) -> Answer<AccountAnswer> => provider_account(&provider, action);
    provider_overview(configured_only: bool) -> Answer<Overview> => providers(configured_only);
    add_agent(agent: Value) -> Answer<NewAgent> => add_agent(agent);
    manage_agent(provider: String, action: Value) -> Answer<crate::providers::AgentResult> => manage_agent(&provider, action);
    remove_agent(provider: String) -> Answer => remove_agent(&provider);
    save_provider_key(provider: String, value: String) -> Answer<ApiProvider> => save_key(&provider, &value);
    delete_provider_key(provider: String) -> Answer<ApiProvider> => delete_key(&provider);
    act_on_skill_packs(action: PackAction) -> Answer<Value> => act_on_skill_packs(action);
    set_obsidian_skills(installed: bool) -> Answer => set_obsidian_skills(installed);
    list_skills() -> Answer<SkillList> => skills();
    load_skill(slug: String) -> Answer<Skill> => skill(&slug);
    create_skill(slug: String, text: SkillText) -> Answer<Skill> => create_skill(&slug, &text);
    save_skill(slug: String, text: SkillText) -> Answer<Skill> => save_skill(&slug, &text);
    delete_skill(slug: String) -> Answer => delete_skill(&slug);
    list_pulled_skills() -> Answer<PulledSkills> => pulled_skills();
    refresh_pulled_skills() -> Answer<PulledSkills> => refresh_pulled_skills();
    load_pulled_skill(id: String) -> Answer<SkillReview> => pulled_skill(&id);
    change_skill_access(change: Value) -> Answer<PulledSkills> => change_skill_access(change);
    box_overview() -> Answer<Vec<BoxHost>> => box_hosts();
    attach_box_host(host: Value) -> Answer => attach_box_host(host);
    detach_box_host(name: String) -> Answer => detach_box_host(&name);
    check_box_host(host: Value) -> Answer<Option<String>> => check_box_host(host);
    box_network() -> Answer<Option<BoxNetwork>> => box_network();
    discover_box_hosts() -> Answer<Vec<Detection>> => discover_box_hosts();
    box_placement() -> Answer<Placement> => box_placement();
    set_default_box(target: Option<ReviewedTarget>) -> Answer => set_default_box(target);
    assign_box(bot: String, target: Option<ReviewedTarget>) -> Answer => assign_box(&bot, target);
    connect_bot_screen(bot: String) -> Answer<BoxConnection> => connect_bot_screen(&bot);
    provision_box(host: String, name: String, bot: Option<String>, is_private: bool) -> Answer => provision_box(&host, &name, bot.as_deref(), is_private);
    start_box(host: String, name: String) -> Answer => start_box(&host, &name);
    stop_box(host: String, name: String) -> Answer => stop_box(&host, &name);
    destroy_box(host: String, name: String, instance_id: String) -> Answer => destroy_box(&host, &name, &instance_id);
    connect_box(host: String, name: String) -> Answer<BoxConnection> => connect_box(&host, &name);
    cloud_view() -> Answer<CloudView> => cloud();
}

#[tauri::command]
async fn act_on_cloud(current: Current, action: Value) -> Answer<CloudView> {
    let answer = current.client.act_on_cloud(action).await?;
    if let Some(page) = answer.open {
        windows::open_web_page(&page);
    }
    Ok(answer.view)
}

client_commands! {
    connector_overview() -> Answer<ConnectorOverview> => connectors();
    connector_cli_login(program: String) -> Answer<CliSignIn> => connector_cli_login(&program);
    add_connector(connector: Value) -> Answer<Connector> => add_connector(connector);
    update_connector(name: String, change: Value) -> Answer<Connector> => update_connector(&name, change);
    remove_connector(name: String) -> Answer => remove_connector(&name);
    remove_connector_account(name: String, account: String) -> Answer<Connector> => remove_connector_account(&name, &account);
    reconnect_connector(name: String) -> Answer<Connector> => reconnect_connector(&name);
    check_connector(name: String) -> Answer<Connector> => check_connector(&name);
}

#[tauri::command]
async fn start_connector_login(current: Current, name: String, attempt: Option<String>, account: Option<String>) -> Answer<Connector> {
    let listener = current.sign_ins.listener().await;
    let port = listener.as_ref().map(|listener| listener.port);
    let started = current.client.start_connector_login(&name, attempt.as_deref(), account.as_deref(), port).await?;
    current.sign_ins.follow(&current.client, App::Connector(name), listener, started.sign_in_url()).await;
    if let Some(page) = started.browser_sign_in_url() {
        windows::open_sign_in(page);
    }
    Ok(started)
}

#[tauri::command]
async fn cancel_connector_login(current: Current, name: String, attempt: Option<String>) -> Answer<Connector> {
    let cancelled = current.client.cancel_connector_login(&name, attempt.as_deref()).await?;
    current.sign_ins.follow(&current.client, App::Connector(name), None, cancelled.sign_in_url()).await;
    Ok(cancelled)
}

client_commands! {
    finish_connector_login(name: String, callback_url: String) -> Answer<Connector> => finish_connector_login(&name, &callback_url);
    byo_clouds() -> Answer<Vec<Cloud>> => byo_clouds();
    save_cloud_token(cloud: String, value: String) -> Answer => save_cloud_token(&cloud, &value);
    delete_cloud_token(cloud: String) -> Answer => delete_cloud_token(&cloud);
    create_cloud_box(cloud: String, spec: Value) -> Answer => create_cloud_box(&cloud, spec);
    start_cloud_box(cloud: String, name: String) -> Answer => start_cloud_box(&cloud, &name);
    stop_cloud_box(cloud: String, name: String) -> Answer => stop_cloud_box(&cloud, &name);
    destroy_cloud_box(cloud: String, name: String) -> Answer => destroy_cloud_box(&cloud, &name);
    connect_cloud_box(cloud: String, name: String) -> Answer<CloudBoxConnection> => connect_cloud_box(&cloud, &name);
    home_capabilities() -> Answer<Value> => call(reqwest::Method::GET, "/v1/home/capabilities", None);
    home_vault(input: Value) -> Answer<Value> => home_vault(input);
    vault_overview() -> Answer<VaultOverview> => vault();
    set_vault_lock(locked: bool) -> Answer => set_vault_lock(locked);
    add_vault_entry(entry: Value) -> Answer => add_vault_entry(entry);
    update_vault_entry(id: String, change: Value) -> Answer => update_vault_entry(&id, change);
    delete_vault_entry(id: String) -> Answer => delete_vault_entry(&id);
    test_vault_key(id: String) -> Answer<KeyTest> => test_vault_key(&id);
    vault_code(id: String) -> Answer<LoginCode> => vault_code(&id);
    preview_vault_import(text: String) -> Answer<ImportPreview> => preview_vault_import(&text);
    import_to_vault(text: String, rows: Vec<u32>, replace: Vec<u32>) -> Answer<Saved> => import_to_vault(&text, &rows, &replace);
    back_up_vault(passphrase: String) -> Answer<String> => back_up_vault(&passphrase);
    restore_vault(bundle: String, passphrase: String) -> Answer<Saved> => restore_vault(&bundle, &passphrase);
    google_overview() -> Answer<GoogleOverview> => google();
}

#[tauri::command]
async fn start_google_login(current: Current, service: String, account: Option<String>, attempt: String) -> Answer<GoogleOverview> {
    let listener = current.sign_ins.listener().await;
    let port = listener.as_ref().map(|listener| listener.port);
    let started = current.client.start_google_login(&service, account.as_deref(), &attempt, port).await?;
    current.sign_ins.follow(&current.client, App::Google, listener, started.sign_in_url()).await;
    open_google_page(started).await
}

#[tauri::command]
async fn finish_google_login(current: Current, callback_url: String) -> Answer<GoogleOverview> {
    let finished = current.client.finish_google_login(&callback_url).await?;
    current.sign_ins.follow(&current.client, App::Google, None, finished.sign_in_url()).await;
    open_google_page(finished).await
}

#[tauri::command]
async fn cancel_google_login(current: Current, attempt: Option<String>) -> Answer<GoogleOverview> {
    let cancelled = current.client.cancel_google_login(attempt.as_deref()).await?;
    current.sign_ins.follow(&current.client, App::Google, None, cancelled.sign_in_url()).await;
    Ok(cancelled)
}

async fn open_google_page(overview: GoogleOverview) -> Answer<GoogleOverview> {
    if let Some(page) = overview.sign_in_url() {
        windows::open_google_sign_in(page)
            .await
            .map_err(|_| ApiError::Refused("Could not open your browser. Select Open the page to try again, or cancel sign-in.".into()))?;
    }
    Ok(overview)
}

client_commands! {
    rename_google_account(account: String, nickname: String) -> Answer<GoogleOverview> => rename_google_account(&account, &nickname);
    set_google_default(service: String, account: String) -> Answer<GoogleOverview> => set_google_default(&service, &account);
    uninstall_google_app(service: String) -> Answer<GoogleOverview> => uninstall_google_app(&service);
    remove_google_account(service: String, account: String) -> Answer => remove_google_account(&service, &account);
    slack_overview() -> Answer<SlackOverview> => slack();
    connect_slack(workspace: Value) -> Answer => connect_slack(workspace);
    remove_slack_workspace(workspace: String) -> Answer => remove_slack_workspace(&workspace);
    set_slack_delivery(workspace: String, channels: Vec<String>) -> Answer => set_slack_delivery(&workspace, &channels);
    add_slack_trigger(trigger: Value) -> Answer => add_slack_trigger(trigger);
    update_slack_trigger(id: String, change: Value) -> Answer => update_slack_trigger(&id, change);
    remove_slack_trigger(id: String) -> Answer => remove_slack_trigger(&id);
    login_status(provider: String) -> Answer<Option<Login>> => login(&provider);
    start_login(provider: String, method: LoginMethod) -> Answer<Option<Login>> => start_login(&provider, method);
    submit_login_code(provider: String, code: String) -> Answer<Option<Login>> => submit_login_code(&provider, &code);
    cancel_login(provider: String) -> Answer<Option<Login>> => cancel_login(&provider);
    local_ai() -> Answer<LocalAi> => local_ai();
    set_up_local_ai(cloud: bool) -> Answer<LocalAiRun> => set_up_local_ai(cloud);
    cancel_local_ai() -> Answer<LocalAiRun> => cancel_local_ai();
    install_status(provider: String) -> Answer<Option<Install>> => install(&provider);
    start_install(provider: String) -> Answer<Option<Install>> => start_install(&provider);
    cancel_install(provider: String) -> Answer<Option<Install>> => cancel_install(&provider);
}

#[tauri::command]
async fn collect_diagnostics(accounts: State<'_, Accounts>, current: Current) -> Answer<String> {
    let local =
        current.local_daemon.as_ref().ok_or_else(|| ApiError::Refused("Local diagnostics are unavailable in Skydocked Home.".into()))?;
    let launch = accounts.launch.as_ref().ok_or_else(|| ApiError::Unreachable("agentd was not found on this computer".to_owned()))?;
    launch.diagnostics(local, None).await
}

#[tauri::command]
async fn check_sandbox(accounts: State<'_, Accounts>, current: Current) -> Answer<bool> {
    let local =
        current.local_daemon.as_ref().ok_or_else(|| ApiError::Refused("Local diagnostics are unavailable in Skydocked Home.".into()))?;
    let launch = accounts.launch.as_ref().ok_or_else(|| ApiError::Unreachable("agentd was not found on this computer".to_owned()))?;
    launch.sandbox_works(local).await
}

/// The text that the user can read and save. The log also comes along when agentd cannot run.
#[tauri::command]
async fn problem_report(accounts: State<'_, Accounts>, current: Current) -> Answer<String> {
    let logs = current.logs();
    if let (Some(local), Some(launch)) = (&current.local_daemon, &accounts.launch) {
        match launch.problem_report(local, &logs).await {
            // agentd has a version of its own.
            Ok(report) => return Ok(report.replacen("System\n", concat!("System\nSkydocked: ", env!("CARGO_PKG_VERSION"), "\n"), 1)),
            Err(error) => crate::journal::error("agentd could not write a problem report", &format!("{error:?}")),
        }
    }
    let system =
        format!("System\nSkydocked: {}\nSystem: {}, {}\n\nLog", env!("CARGO_PKG_VERSION"), std::env::consts::OS, std::env::consts::ARCH);
    Ok(format!("{system}\n{}\n", crate::journal::recent(&logs, 2 * 1024 * 1024)))
}

#[tauri::command(async)]
fn log_event(_current: Current, event: crate::journal::WindowEvent) {
    crate::journal::write_window(&event);
}

#[tauri::command]
fn debug_logging() -> bool {
    crate::journal::get().is_some_and(crate::journal::Journal::is_debug)
}

#[tauri::command]
fn set_debug_logging(on: bool) -> Result<(), String> {
    crate::journal::get().map_or(Ok(()), |journal| journal.set_debug(on)).map_err(|error| error.to_string())
}

client_commands! {
    stop_turn(bot_id: String, turn_id: String) -> Answer => stop(&bot_id, &turn_id);
    decide(bot_id: String, call_id: String, allow: bool) -> Answer => decide(&bot_id, &call_id, decision(allow));
    settle_question_card(id: String, is_run: bool, call_id: String, settlement: Value) -> Answer =>
        settle_question_card(&id, is_run, &call_id, settlement);
    forget_bot(bot_id: String) -> Answer => forget(&bot_id);
    reset_conversations(bot_ids: Vec<String>) -> Answer => forget_all(bot_ids);
}

#[tauri::command]
async fn calendar_review(current: Current, conversation: String, is_run: bool, call_id: String, action: Value) -> Answer<Value> {
    let session = if is_run { conversation } else { current.client.session_of(&conversation)? };
    let path = agentd::path_of(&["sessions", &session, "calendar", &call_id]);
    current.client.call_within(std::time::Duration::from_secs(70), reqwest::Method::POST, &path, Some(action)).await
}

#[tauri::command]
async fn answer_vault_form(
    current: Current,
    conversation: String,
    is_run: bool,
    call_id: String,
    values: Option<HashMap<String, String>>,
) -> Answer {
    let session = if is_run { conversation } else { current.client.session_of(&conversation)? };
    current.client.answer_vault_form(&session, &call_id, values).await
}

#[tauri::command]
async fn sync_desktop(_current: Current, app: AppHandle, shell: State<'_, Shell>, desktop: Desktop) -> Answer {
    let new_layout = desktop.layout != shell.desktop.borrow().layout;
    if new_layout && let Some(window) = app.get_webview_window(QUICK_CHAT) {
        let _ = window.destroy();
    }
    shell.desktop.send_replace(desktop);
    Ok(())
}

#[tauri::command]
fn looking_at(_current: Current, shell: State<'_, Shell>, bot_id: Option<String>) -> Answer {
    *shell.in_quick_chat.lock().unwrap() = bot_id;
    Ok(())
}

#[tauri::command]
async fn notify(_current: Current, app: AppHandle, shell: State<'_, Shell>, notice: Notice) -> Answer {
    let focused = app
        .get_webview_window(QUICK_CHAT)
        .is_some_and(|window| window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false));
    if !crate::quick_chat::should_notify(focused, shell.in_quick_chat.lock().unwrap().as_deref(), &notice.thread_id) {
        return Ok(());
    }
    shell.notifier.show(notice).await.map_err(|error| ApiError::Refused(error.to_string()))
}

#[tauri::command]
async fn show_quick_chat(shell: State<'_, Shell>, bot_id: String) -> Answer {
    let _ = shell.actions.send(Action::QuickChat(bot_id));
    Ok(())
}

#[tauri::command]
async fn hide_quick_chat(window: WebviewWindow) -> Answer {
    let _ = window.hide();
    Ok(())
}

#[tauri::command]
async fn captured_region(shell: State<'_, Shell>) -> Answer<Option<Region>> {
    shell.point_and_chat.region()
}

#[tauri::command]
async fn captured_picture(shell: State<'_, Shell>) -> Answer<Response> {
    shell.point_and_chat.take_picture().map(Response::new)
}

/// Opens a page as a clicked link does. It reads nothing from the screen and sends no input.
#[tauri::command]
async fn open_user_browser(window: WebviewWindow, page: crate::user_browser::Page) -> Answer<String> {
    let url = page.url.ok_or_else(|| ApiError::Refused("Name a page to open.".into()))?;
    if window.label() != crate::windows::MAIN {
        return Err(ApiError::Refused("Open pages from the main window.".into()));
    }
    let browser = crate::user_browser::find(page.name)?;
    browser.open(&url)?;
    Ok(browser.name)
}

#[tauri::command]
async fn start_computer_use(
    current: Current,
    window: WebviewWindow,
    draft: String,
    selection: Selection,
    direct_desktop: bool,
    chat: Option<crate::computer_use::ChatTask>,
    color: String,
) -> Answer<String> {
    crate::computer_use::start(&current.client, &window, draft, selection, direct_desktop, chat, color).await
}

#[tauri::command]
async fn stop_computer_use() -> Answer {
    crate::computer_use::stop();
    Ok(())
}

#[tauri::command]
async fn ask_about_screen(shell: State<'_, Shell>, current: Current, question: Question) -> Answer<Value> {
    shell.point_and_chat.ask(&current.client, &question).await
}

/// The window opens hidden and calls this when its picture is ready.
#[tauri::command]
async fn show_point_and_chat(window: WebviewWindow) -> Answer {
    let _ = window.show().and_then(|()| window.set_focus());
    Ok(())
}

#[tauri::command]
async fn capture_again(app: AppHandle) -> Answer {
    async_runtime::spawn(point_and_chat::capture_again(app));
    Ok(())
}

#[tauri::command]
async fn dismiss_point_and_chat(window: WebviewWindow) -> Answer {
    let _ = window.destroy();
    Ok(())
}

#[tauri::command]
async fn open_main(window: WebviewWindow, shell: State<'_, Shell>, bot_id: String) -> Answer {
    let _ = window.hide();
    let _ = shell.actions.send(Action::Main(Some(bot_id)));
    Ok(())
}

#[tauri::command]
async fn open_provider_settings(window: WebviewWindow, shell: State<'_, Shell>) -> Answer {
    let _ = window.hide();
    let _ = shell.actions.send(Action::ProviderSettings);
    Ok(())
}

#[derive(Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
enum Agentd {
    Connecting,
    Connected { url: String },
    Unavailable { reason: String },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    agentd: Agentd,
    shortcut: Shortcut,
    tray_shown: bool,
    notifications: Option<String>,
    #[cfg(not(windows))]
    hyprland: Option<crate::hyprland::Report>,
    #[cfg(windows)]
    hyprland: Option<()>,
    open_at_login: Option<bool>,
}

#[tauri::command]
async fn desktop_status(shell: State<'_, Shell>, current: Current) -> Answer<Status> {
    let agentd = match &*current.client.link().borrow() {
        Link::Connecting => Agentd::Connecting,
        Link::Connected(endpoint) => Agentd::Connected { url: endpoint.url.clone() },
        Link::Unavailable(reason) => Agentd::Unavailable { reason: reason.clone() },
    };
    #[cfg(windows)]
    let (notifications, hyprland) = (shell.notifier.server().await, None);
    #[cfg(not(windows))]
    let (notifications, hyprland) = {
        let layout = shell.desktop.borrow().layout;
        let hyprland = async {
            match &shell.hyprland {
                Some(hyprland) => Some(hyprland.report(layout).await),
                None => None,
            }
        };
        tokio::join!(shell.notifier.server(), hyprland)
    };
    let shortcut = shell.shortcut.borrow().clone();
    let tray_shown = *shell.tray.borrow();
    let open_at_login = shell.autostart.is_on().inspect_err(|error| crate::journal::error("open at login could not be read", error)).ok();
    Ok(Status { agentd, shortcut, tray_shown, notifications, hyprland, open_at_login })
}

#[tauri::command]
async fn set_open_at_login(shell: State<'_, Shell>, on: bool) -> Answer {
    Ok(shell.autostart.set(on)?)
}

#[tauri::command]
fn installed_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
fn bug_reporting_enabled() -> bool {
    reports::is_enabled()
}

#[tauri::command]
async fn submit_bug_report(report: Value) -> Sent {
    reports::submit(report).await
}

#[tauri::command]
async fn bug_report_status(id: String) -> reports::Progress {
    reports::status(&id).await
}

#[tauri::command]
fn report_facts(app: AppHandle, current: Current) -> Facts {
    Facts::collect(app.package_info().version.to_string(), current.local_daemon.is_none(), updater::is_appimage(&app))
}

#[tauri::command]
async fn check_for_update(app: AppHandle, channel: ReleaseChannel) -> Result<Option<Offer>, Problem> {
    updater::check(&updater::for_channel(&app, channel)?).await
}

static UPDATE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[tauri::command]
async fn cached_update(app: AppHandle, channel: ReleaseChannel) -> Result<Option<Offer>, Problem> {
    let _guard = UPDATE_LOCK.lock().await;
    updater::cached(&updater::for_channel(&app, channel)?, &updater::cache(&app, channel)?)
}

#[tauri::command]
async fn download_update(app: AppHandle, channel: ReleaseChannel, version: String, progress: Channel<Progress>) -> Result<Offer, Problem> {
    let _guard = UPDATE_LOCK.lock().await;
    updater::stage(&updater::for_channel(&app, channel)?, &updater::cache(&app, channel)?, &version, |step| drop(progress.send(step))).await
}

/// The button is off while a Bot works, but a routine, a phone or an approval can start one after the click.
async fn refuse_while_working(app: &AppHandle) -> Result<(), Problem> {
    let current = app.state::<Accounts>().current();
    if current.local_daemon.is_some() && current.client.is_working().await {
        return Err(Problem { kind: updater::Trouble::Busy, message: "A Bot is working".into() });
    }
    Ok(())
}

#[tauri::command]
async fn install_update(app: AppHandle, channel: ReleaseChannel, version: String, progress: Channel<Progress>) -> Result<(), Problem> {
    let _guard = UPDATE_LOCK.lock().await;
    let source = updater::for_channel(&app, channel)?;
    if cfg!(target_os = "linux") {
        let database = app.state::<Accounts>().current().local_daemon.as_ref().map(|home| home.join("agentd.sqlite"));
        let key = app.config().plugins.0["updater"]["pubkey"].as_str().unwrap_or_default();
        updater::activate(&source, &updater::cache(&app, channel)?, &updater::image(&app)?, &version, async |candidate| {
            let mut command = tokio::process::Command::new(candidate);
            command.arg("--verify-preview").args(database).kill_on_drop(true);
            let check = tokio::time::timeout(std::time::Duration::from_secs(120), command.output()).await;
            if let Ok(Ok(output)) = check
                && output.status.success()
                && String::from_utf8_lossy(&output.stdout).trim() == format!("{version} {key}")
            {
                return refuse_while_working(&app).await;
            }
            Err(std::io::Error::other("The new app or its database check failed. Your current version is still installed.").into())
        })
        .await?;
    } else {
        #[cfg(windows)]
        {
            drop(progress);
            updater::install_windows(&source, &updater::cache(&app, channel)?, &version, async || refuse_while_working(&app).await).await?;
        }
        #[cfg(not(windows))]
        updater::install(&source, &version, |step| drop(progress.send(step))).await?;
    }
    app.restart()
}

#[tauri::command]
async fn detect_hardware() -> Answer<Hardware> {
    Ok(hardware::current())
}

#[tauri::command]
async fn voice_status(current: Current, engine: Engine) -> Answer<voice::Status> {
    Ok(current.voice.status(&engine).await)
}

#[tauri::command]
async fn download_model(current: Current, id: String, progress: Channel<downloads::Progress>) -> Answer {
    current.voice.install(&id, |step| drop(progress.send(step))).await.map_err(ApiError::Refused)
}

#[tauri::command]
fn cancel_download(current: Current) {
    current.voice.downloads.cancel();
}

#[tauri::command]
fn kokoro_installed(shell: State<'_, Shell>, pack: Option<crate::kokoro::Pack>) -> bool {
    shell.kokoro.pack(pack.unwrap_or_default()).installed()
}

#[tauri::command]
async fn prepare_kokoro(shell: State<'_, Shell>, pack: Option<crate::kokoro::Pack>) -> Answer {
    shell.kokoro.pack(pack.unwrap_or_default()).prepare().await.map_err(ApiError::Refused)
}

#[tauri::command]
async fn install_kokoro(shell: State<'_, Shell>, pack: Option<crate::kokoro::Pack>, progress: Channel<downloads::Progress>) -> Answer {
    shell.kokoro.pack(pack.unwrap_or_default()).install(|step| drop(progress.send(step))).await.map_err(ApiError::Refused)
}

#[tauri::command]
fn cancel_kokoro(shell: State<'_, Shell>, pack: Option<crate::kokoro::Pack>) {
    shell.kokoro.pack(pack.unwrap_or_default()).cancel();
}

#[tauri::command]
async fn remove_kokoro(shell: State<'_, Shell>, pack: Option<crate::kokoro::Pack>) -> Answer {
    shell.kokoro.pack(pack.unwrap_or_default()).remove().await.map_err(ApiError::Refused)
}

#[tauri::command]
fn cancel_kokoro_speech(shell: State<'_, Shell>, request: String) {
    shell.kokoro.interrupt(request);
}

#[tauri::command]
async fn speak_kokoro(
    shell: State<'_, Shell>,
    text: String,
    pack: Option<crate::kokoro::Pack>,
    voice: Option<String>,
    speed: Option<f32>,
    request: String,
) -> Answer<Response> {
    let pack = pack.unwrap_or_default();
    let installation = shell.kokoro.pack(pack);
    let work = installation.speak(&text, voice.as_deref(), speed);
    let pcm = shell
        .kokoro
        .until_stopped(&request, work)
        .await
        .map_err(|message| if installation.installed() { ApiError::Refused(message) } else { ApiError::Missing(message) })?;
    // Keep raw IPC binary. The native sample rate (u32 LE) precedes mono signed 16-bit PCM.
    let mut audio = Vec::with_capacity(4 + pcm.len());
    audio.extend_from_slice(&pack.sample_rate().to_le_bytes());
    audio.extend_from_slice(&pcm);
    Ok(Response::new(audio))
}

#[tauri::command]
async fn adopt_model(current: Current, path: String) -> Answer<Adopted> {
    current.voice.downloads.adopt(&path).await.map_err(ApiError::Refused)
}

client_commands! {
    hosted_voices() -> Answer<serde_json::Value> => hosted_voices();
    speech_providers() -> Answer<Vec<SpeechProvider>> => speech_providers();
    save_speech_key(provider: String, value: String) -> Answer<SpeechProvider> => save_speech_key(&provider, &value);
    delete_speech_key(provider: String) -> Answer<SpeechProvider> => delete_speech_key(&provider);
}

#[tauri::command]
async fn list_microphones(current: Current) -> Answer<Vec<Microphone>> {
    current.voice.microphones().await.map_err(ApiError::Refused)
}

#[tauri::command]
async fn start_microphone_test(current: Current, id: u32, microphones: Vec<String>) -> Answer {
    current.voice.start_test(id, &microphones).await.map_err(ApiError::Refused)
}

#[tauri::command]
async fn finish_microphone_test(current: Current, id: u32) -> Answer<Response> {
    current.voice.finish_test(id).await.map(Response::new).map_err(ApiError::Refused)
}

#[tauri::command]
async fn start_dictation(current: Current, id: u32, engine: Engine, microphones: Vec<String>, levels: Channel<f32>) -> Answer {
    current
        .voice
        .start(id, engine, &microphones, move |level| {
            let _ = levels.send(level);
        })
        .await
        .map_err(ApiError::Refused)
}

#[tauri::command]
async fn finish_dictation(current: Current, id: u32) -> Answer<String> {
    current.voice.finish(id).await.map_err(ApiError::Refused)
}

#[tauri::command]
fn cancel_dictation(current: Current, id: u32) {
    current.voice.cancel(id);
}

#[tauri::command]
async fn prepare_voice_call(current: Current, engine: Engine, microphones: Vec<String>) -> Answer {
    current.voice.prepare_call(engine, &microphones).await.map_err(ApiError::Refused)
}

#[tauri::command]
async fn release_voice_call(current: Current) -> Answer {
    current.voice.release_call().await;
    Ok(())
}

#[tauri::command]
async fn start_voice_call(
    current: Current,
    id: u32,
    engine: Engine,
    microphones: Vec<String>,
    events: Channel<CallEvent>,
    levels: Channel<f32>,
) -> Answer<bool> {
    let send = move |event| events.send(event).is_ok();
    let show = move |level| {
        let _ = levels.send(level);
    };
    current.voice.start_call(id, engine, &microphones, send, show).await.map_err(ApiError::Refused)
}

/// Recording a call works on Linux only.
#[cfg(unix)]
mod meeting_recording {
    use super::*;
    use crate::voice::NewRecording;

    #[tauri::command]
    pub async fn claim_recording(current: Current) -> Answer<Value> {
        current.client.claim_recording().await
    }

    #[tauri::command]
    pub async fn begin_recording(
        current: Current,
        id: String,
        link: Option<String>,
        engine: Option<Engine>,
        microphones: Vec<String>,
    ) -> Answer {
        current.voice.begin_recording(NewRecording { id, link, engine, microphones }).await.map_err(ApiError::Refused)
    }
}

#[cfg(windows)]
mod meeting_recording {
    use super::*;

    fn unavailable<T>() -> Answer<T> {
        Err(ApiError::Refused("Skydocked records meetings on Linux only.".into()))
    }

    #[tauri::command]
    pub async fn claim_recording() -> Answer<Value> {
        unavailable()
    }

    #[tauri::command]
    pub async fn begin_recording() -> Answer {
        unavailable()
    }
}
use meeting_recording::*;

client_commands! {
    open_voice_call(call: NewCall) -> Answer<String> => open_voice_call(&call);
    take_call_turn(call_id: String, turn: Turn) -> Answer => take_call_turn(&call_id, &turn);
    end_voice_call(call_id: String) -> Answer => end_voice_call(&call_id);
    call_report(call_id: String) -> Answer<Value> => call_report(&call_id);
}

#[tauri::command]
async fn follow_voice_call(window: WebviewWindow, current: Current, call_id: String, updates: Channel<Value>) -> Answer {
    let client = current.client.clone();
    begin(&window, &current, Followed::Call, async move {
        client.follow_voice_call(&call_id, |update| updates.send(update).is_ok()).await;
    });
    Ok(())
}

/// Hosted speech in parts, so that a call can play the first one while the voice still speaks the rest.
#[tauri::command]
async fn stream_speech(
    current: Current,
    provider: PlaybackProvider,
    voice: String,
    text: String,
    parts: Channel<InvokeResponseBody>,
) -> Answer {
    current.client.stream_speech(provider, &voice, &text, |part| parts.send(InvokeResponseBody::Raw(part)).is_ok()).await
}

#[tauri::command]
async fn stop_voice_call(current: Current, id: u32) -> Answer {
    current.voice.stop_call(id).await;
    Ok(())
}

#[tauri::command]
fn mute_voice_call(current: Current, id: u32, muted: bool) {
    current.voice.mute_call(id, muted);
}

#[cfg(test)]
mod home_commands {
    use super::*;
    use tauri::{
        WebviewWindowBuilder,
        ipc::CallbackFn,
        test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder},
        webview::InvokeRequest,
    };

    /// Playwright drives the built page through the real command handlers. Only
    /// the webview transport is replaced. See scripts/verify/home-parity.mjs.
    #[test]
    #[ignore = "run by the two-device browser harness"]
    fn parity_device() {
        use std::io::BufRead;

        let local = std::path::PathBuf::from(std::env::var_os("SKYDOCKED_PARITY_DEVICE").unwrap());
        let root = local.join("desktop");
        std::fs::create_dir_all(&root).unwrap();
        let accounts = Accounts::open(root, local, None).unwrap();
        accounts.current().documents.save("onboarding_completed", r#"{"version":1,"value":true}"#).unwrap();
        let app = mock_builder()
            .manage(accounts)
            .invoke_handler(tauri::generate_handler![
                home_status,
                home_login,
                home_sync_status,
                home_sync,
                home_history,
                home_disconnect,
                load_documents,
                save_document,
                box_overview,
                box_placement,
                byo_clouds,
                vault_overview,
                add_vault_entry,
                set_vault_lock,
                list_memories,
                get_permissions,
                provider_overview,
                provider_account,
                weekly_usage,
                usage_limits,
                list_skills,
                list_pulled_skills,
                refresh_pulled_skills,
                act_on_skill_packs,
            ])
            .build(tauri::generate_context!())
            .unwrap();
        let window = WebviewWindowBuilder::<MockRuntime, _>::new(&app, "main", Default::default()).build().unwrap();
        for line in std::io::stdin().lock().lines() {
            let (cmd, args): (String, Value) = serde_json::from_str(&line.unwrap()).unwrap();
            let request = InvokeRequest {
                cmd,
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" }.parse().unwrap(),
                body: InvokeBody::Json(args),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_owned(),
            };
            let result = get_ipc_response(&window, request).map(|answer| answer.deserialize::<Value>().unwrap());
            println!("reply {}", serde_json::to_string(&result).unwrap());
        }
        tauri::async_runtime::block_on(app.state::<Accounts>().finish());
    }

    #[test]
    fn main_can_submit_the_move_flag_and_other_windows_cannot_sign_in() {
        let root = tempfile::tempdir().unwrap();
        let accounts = Accounts::open(root.path().into(), root.path().join("agentd"), None).unwrap();
        let app = mock_builder()
            .manage(accounts)
            .invoke_handler(tauri::generate_handler![home_status, home_login, home_move_follow_ups])
            .build(tauri::generate_context!())
            .unwrap();
        for label in ["main", "quick-chat", "point-and-chat"] {
            let window = WebviewWindowBuilder::<MockRuntime, _>::new(&app, label, Default::default()).build().unwrap();
            let call = |command: &str, args: Value| {
                get_ipc_response(
                    &window,
                    InvokeRequest {
                        cmd: command.into(),
                        callback: CallbackFn(0),
                        error: CallbackFn(1),
                        url: if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" }.parse().unwrap(),
                        body: InvokeBody::Json(args),
                        headers: Default::default(),
                        invoke_key: INVOKE_KEY.to_owned(),
                    },
                )
            };
            let status: Value = call("home_status", json!({})).unwrap().deserialize().unwrap();
            assert_eq!(status, json!({"kind":"local"}));
            if label == "main" {
                let home = json!({"generation":1,"target":{"Home":{"server":"https://skydocked.test","device":{
                    "account":{"id":"test","email":"me@example.test"},"token":"test-token"
                }}}});
                crate::home::write_settings(&root.path().join("home.json"), &home.to_string()).unwrap();
                let error = call("home_move_follow_ups", json!({})).unwrap_err();
                assert!(error.as_str().unwrap().contains("only on the local installation"), "{error}");
                std::fs::remove_file(root.path().join("home.json")).unwrap();
            } else {
                let error = call("home_move_follow_ups", json!({})).unwrap_err();
                assert!(error.as_str().unwrap().contains("not allowed"), "{error}");
            }
            let args = json!({"server":"file:///invalid","email":"me@example.test","password":"test","move":true,"bots":[]});
            let error = call("home_login", args).unwrap_err();
            let expected = if label == "main" { "HTTPS" } else { "not allowed" };
            assert!(error.as_str().unwrap().contains(expected), "{error}");
        }
    }

    #[test]
    fn a_switch_keeps_the_app_and_never_mixes_two_accounts() {
        let root = tempfile::tempdir().unwrap();
        let selection = root.path().join("home.json");
        let accounts = Accounts::open(root.path().into(), root.path().join("agentd"), None).unwrap();
        let app = mock_builder()
            .manage(accounts)
            .invoke_handler(tauri::generate_handler![home_status, load_documents, save_document])
            .build(tauri::generate_context!())
            .unwrap();
        let window = WebviewWindowBuilder::<MockRuntime, _>::new(&app, "main", Default::default()).build().unwrap();
        let call = |page: u64, command: &str, args: Value| {
            let request = InvokeRequest {
                cmd: command.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" }.parse().unwrap(),
                body: InvokeBody::Json(args),
                headers: [("x-skydocked-account".parse().unwrap(), page.into())].into_iter().collect(),
                invoke_key: INVOKE_KEY.to_owned(),
            };
            get_ipc_response(&window, request).map(|answer| answer.deserialize::<Value>().unwrap())
        };
        let save = |page, text: &str| call(page, "save_document", json!({"key":"skydocked","text":text}));
        let accounts = app.state::<Accounts>();
        let switch = || tauri::async_runtime::block_on(accounts.switch());

        save(0, "local").unwrap();
        let running = accounts.current();
        let home = json!({"generation":0,"target":{"Home":{"server":"https://skydocked.test","device":{
            "account":{"id":"test","email":"me@example.test"},"token":"test-token"
        }}}});
        crate::home::write_settings(&selection, &home.to_string()).unwrap();
        assert_eq!(switch().unwrap(), 1);

        assert!(save(0, "late local").unwrap_err().as_str().unwrap().contains("changed accounts"));
        assert!(call(0, "load_documents", json!({})).is_err());
        assert_eq!(call(1, "home_status", json!({})).unwrap()["kind"], "home");
        assert_eq!(call(1, "load_documents", json!({})).unwrap(), json!({}));
        save(1, "home").unwrap();
        running.documents.save("skydocked", "local, saved during the switch").unwrap();
        assert_eq!(call(1, "load_documents", json!({})).unwrap(), json!({"skydocked":"home"}));

        std::fs::remove_file(&selection).unwrap();
        assert_eq!(switch().unwrap(), 2);
        assert!(save(1, "late home").is_err());
        assert_eq!(call(2, "load_documents", json!({})).unwrap(), json!({"skydocked":"local, saved during the switch"}));

        crate::home::write_settings(&selection, "damaged").unwrap();
        assert!(switch().is_err());
        save(2, "still open").unwrap();
        tauri::async_runtime::block_on(accounts.finish());
    }
}
