use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
    sync::Arc,
};

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{
    AppHandle, Manager, State, WebviewWindow, Wry, async_runtime,
    ipc::{Channel, Invoke, Response},
};

use crate::{
    Followed, Shell,
    agentd::{self, ApiError, Decision, Link, Message},
    boxes::{BoxConnection, BoxHost},
    browser::{BrowserAction, BrowserView, SiteLogins},
    byo_boxes::{Cloud, CloudBoxConnection},
    cloud::CloudView,
    connectors::{CliSignIn, Connector, ConnectorOverview},
    desktop::{Action, Desktop},
    draft_cards::{Draft, DraftCard},
    follow::{Update, follow as follow_bot, follow_run as follow_one_run},
    google::GoogleOverview,
    hardware::{self, Hardware},
    home::{Connection, Profile, ProfileBot},
    hyprland::Report,
    library::{FilePreview, LibraryFiles, downloads_folder},
    link_preview::PreviewAnswer,
    memories::{Memory, NewMemory},
    multi_agent::Action as TeamAction,
    notify::Notice,
    pages::{Format, Page, PageFile, Share, Theme},
    point_and_chat::{self, Question, Region},
    policies::{HistoryFormat, Rule, ToolRule},
    providers::{ApiProvider, Cli, Install, Login, LoginMethod, Overview, Selection},
    routines::{Listing, RoutineChange, Run, Schedule},
    search::Found,
    settings_vault::{ImportPreview, KeyTest, LoginCode, Saved, VaultOverview},
    shortcut::Shortcut,
    skills::{PulledSkills, Skill, SkillDecision, SkillList, SkillReview, SkillText},
    slack::SlackOverview,
    speech::SpeechProvider,
    spoken::{PlaybackProvider, Transcript},
    triggers::{EventLog, TestResult},
    updater::{self, Offer, Problem, Progress, ReleaseChannel},
    voice::{
        self, CallEvent, Engine,
        downloads::{self, Adopted},
        microphones::Microphone,
    },
    windows::{self, QUICK_CHAT},
};

type Answer<T = ()> = Result<T, ApiError>;

pub fn handler() -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        act_in_browser,
        act_on_cloud,
        add_connector,
        add_dictionary_words,
        add_memory,
        add_slack_trigger,
        add_vault_entry,
        adopt_model,
        answer_vault_form,
        ask_about_screen,
        attach_box_host,
        back_up_vault,
        box_overview,
        byo_clouds,
        cancel_connector_login,
        cancel_dictation,
        cancel_download,
        cancel_google_login,
        cancel_install,
        cancel_kokoro,
        cancel_login,
        capture_again,
        captured_picture,
        captured_region,
        check_connector,
        check_for_update,
        clean_transcript,
        cloud_view,
        collect_diagnostics,
        connect_box,
        connect_cloud_box,
        connect_slack,
        connector_cli_login,
        connector_overview,
        create_box,
        create_cloud_box,
        create_routine,
        create_skill,
        decide,
        decide_pulled_skill,
        decide_run,
        decision_events,
        decision_inbox,
        delete_cloud_token,
        delete_library_file,
        delete_memory,
        delete_provider_key,
        delete_routine,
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
        dismiss_point_and_chat,
        download_model,
        draft_card,
        export_approvals,
        export_page,
        finish_connector_login,
        finish_dictation,
        finish_microphone_test,
        follow,
        follow_browser,
        follow_routines,
        follow_run,
        forget_bot,
        goal_chat_source,
        goal_request,
        google_overview,
        hide_quick_chat,
        home_login,
        home_move_follow_ups,
        home_logout,
        home_profile,
        home_restart,
        home_revision,
        home_status,
        import_to_vault,
        install_kokoro,
        install_status,
        install_update,
        installed_version,
        kokoro_installed,
        prepare_kokoro,
        list_dictionary,
        list_library_files,
        list_memories,
        list_microphones,
        list_pulled_skills,
        list_site_logins,
        list_skills,
        list_tool_rules,
        load_documents,
        load_pulled_skill,
        load_skill,
        login_status,
        looking_at,
        multi_agent,
        mute_voice_call,
        notify,
        open_main,
        open_page,
        open_provider_settings,
        open_session,
        preview_library_file,
        preview_link,
        preview_vault_import,
        provider_overview,
        reconnect_connector,
        refresh_pulled_skills,
        remove_connector,
        remove_connector_account,
        remove_dictionary_word,
        remove_document,
        remove_google_account,
        remove_kokoro,
        remove_slack_trigger,
        remove_slack_workspace,
        reset_conversations,
        restore_vault,
        rotate_hook_secret,
        run_routine,
        save_attachment,
        save_cloud_token,
        save_document,
        save_draft_card,
        review_draft_card,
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
        set_google_default,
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
        submit_login_code,
        sync_desktop,
        synthesize_speech,
        test_trigger,
        test_vault_key,
        trigger_events,
        update_connector,
        update_routine,
        update_slack_trigger,
        update_vault_entry,
        vault_code,
        vault_overview,
        voice_preflight,
        voice_status,
    ]
}

#[tauri::command]
fn home_status(connection: State<'_, Arc<Connection>>) -> Value {
    json!(connection.status())
}

#[tauri::command]
async fn home_login(
    connection: State<'_, Arc<Connection>>,
    server: String,
    email: String,
    password: String,
    r#move: bool,
    bots: Vec<ProfileBot>,
) -> Result<(), String> {
    connection.login(&server, &email, &password, r#move, bots).await
}

#[tauri::command]
async fn home_move_follow_ups<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    connection: State<'_, Arc<Connection>>,
    cancel: Option<crate::home::ReviewedMessage>,
) -> Result<Value, String> {
    if window.label() != windows::MAIN {
        return Err("Review queued messages in the main Orbit window.".into());
    }
    connection.move_follow_ups(cancel).await
}

#[tauri::command]
async fn home_logout(connection: State<'_, Arc<Connection>>) -> Result<(), String> {
    connection.logout().await
}

#[tauri::command]
fn home_restart(app: AppHandle) {
    app.request_restart();
}

#[tauri::command]
async fn home_profile(window: WebviewWindow, connection: State<'_, Arc<Connection>>) -> Result<Profile, String> {
    if window.label() == windows::MAIN { connection.client.home_profile().await } else { connection.client.read_profile().await }
}

#[tauri::command]
async fn home_revision(connection: State<'_, Arc<Connection>>) -> Result<u64, String> {
    connection.client.home_revision().await
}

#[tauri::command]
async fn save_home_profile(connection: State<'_, Arc<Connection>>, revision: u64, bots: Vec<ProfileBot>) -> Result<Profile, String> {
    connection.client.save_home_profile(revision, bots).await
}

#[tauri::command]
async fn load_documents(connection: State<'_, Arc<Connection>>) -> Answer<BTreeMap<String, String>> {
    Ok(connection.documents.load()?)
}

#[tauri::command]
async fn save_document(connection: State<'_, Arc<Connection>>, key: String, text: String) -> Answer {
    Ok(connection.documents.save(&key, &text)?)
}

#[tauri::command]
async fn remove_document(connection: State<'_, Arc<Connection>>, key: String) -> Answer {
    Ok(connection.documents.remove(&key)?)
}

fn begin(window: &WebviewWindow, shell: &Shell, followed: Followed, work: impl Future<Output = ()> + Send + 'static) {
    let task = async_runtime::spawn(work);
    if let Some(earlier) = shell.follows.lock().unwrap().insert((window.label().to_owned(), followed), task) {
        earlier.abort();
    }
}

fn decision(allow: bool) -> Decision {
    if allow { Decision::Approve } else { Decision::Deny }
}

#[tauri::command]
async fn follow(window: WebviewWindow, shell: State<'_, Shell>, bot_id: String, updates: Channel<Update>) -> Answer {
    let client = shell.client.clone();
    begin(&window, &shell, Followed::Bot(bot_id.clone()), async move {
        follow_bot(&client, &bot_id, |update| drop(updates.send(update))).await;
    });
    Ok(())
}

#[tauri::command]
async fn follow_routines(window: WebviewWindow, shell: State<'_, Shell>, updates: Channel<Listing>) -> Answer {
    let client = shell.client.clone();
    begin(&window, &shell, Followed::Routines, async move {
        client.follow_routines(|listing| drop(updates.send(listing))).await;
    });
    Ok(())
}

#[tauri::command]
async fn follow_browser(window: WebviewWindow, shell: State<'_, Shell>, bot_id: Option<String>, views: Channel<BrowserView>) -> Answer {
    let client = shell.client.clone();
    begin(&window, &shell, Followed::Browser, async move {
        if let Some(bot) = bot_id {
            client.follow_browser(&bot, |view| drop(views.send(view))).await;
        }
    });
    Ok(())
}

#[tauri::command]
async fn act_in_browser(shell: State<'_, Shell>, bot_id: String, page: Option<String>, action: BrowserAction) -> Answer {
    shell.client.act_in_browser(&bot_id, page.as_deref(), &action).await
}

#[tauri::command]
async fn list_site_logins(shell: State<'_, Shell>) -> Answer<SiteLogins> {
    shell.client.site_logins().await
}

#[tauri::command]
async fn save_site_login(shell: State<'_, Shell>, site: String, username: String, password: String) -> Answer {
    shell.client.save_site_login(&site, &username, &password).await
}

#[tauri::command]
async fn delete_site_login(shell: State<'_, Shell>, site: String) -> Answer {
    shell.client.delete_site_login(&site).await
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum GoalRequest {
    List,
    Read { id: String },
    Create { draft: Value },
    Close { id: String, pause_schedule: bool },
}

#[tauri::command]
async fn goal_request(shell: State<'_, Shell>, request: GoalRequest) -> Answer<Value> {
    use agentd::path_of;
    let closes = matches!(request, GoalRequest::Close { .. });
    let (method, path, body) = match request {
        GoalRequest::List => (Method::GET, path_of(&["goals"]), None),
        GoalRequest::Read { id } => (Method::GET, path_of(&["goals", &id]), None),
        GoalRequest::Create { draft } => (Method::POST, path_of(&["goals"]), Some(draft)),
        GoalRequest::Close { id, pause_schedule } => {
            (Method::POST, path_of(&["goals", &id, "close"]), Some(json!({ "pauseSchedule": pause_schedule })))
        }
    };
    let answer = shell.client.call(method, &path, body).await?;
    if closes {
        shell.client.routines_changed.notify_one();
    }
    Ok(answer)
}

#[tauri::command]
fn goal_chat_source(shell: State<'_, Shell>, bot_id: String) -> Answer<String> {
    shell.client.session_of(&bot_id)
}

#[tauri::command]
async fn follow_run(window: WebviewWindow, shell: State<'_, Shell>, session_id: String, updates: Channel<Update>) -> Answer {
    let client = shell.client.clone();
    begin(&window, &shell, Followed::Run(session_id.clone()), async move {
        follow_one_run(&client, &session_id, |update| drop(updates.send(update))).await;
    });
    Ok(())
}

#[tauri::command]
async fn create_routine(shell: State<'_, Shell>, bot_id: String, routine: RoutineChange) -> Answer<String> {
    shell.client.create_routine(&bot_id, &routine).await
}

#[tauri::command]
async fn update_routine(shell: State<'_, Shell>, routine_id: String, change: RoutineChange) -> Answer {
    shell.client.update_routine(&routine_id, &change).await
}

#[tauri::command]
async fn delete_routine(shell: State<'_, Shell>, routine_id: String, base_updated_at: Option<String>) -> Answer {
    shell.client.delete_routine(&routine_id, base_updated_at.as_deref()).await
}

#[tauri::command]
async fn run_routine(shell: State<'_, Shell>, routine_id: String) -> Answer<Run> {
    shell.client.run_routine(&routine_id).await
}

#[tauri::command]
async fn trigger_events(shell: State<'_, Shell>, routine_id: String) -> Answer<EventLog> {
    shell.client.trigger_events(&routine_id).await
}

#[tauri::command]
async fn rotate_hook_secret(shell: State<'_, Shell>, routine_id: String) -> Answer<String> {
    shell.client.rotate_hook_secret(&routine_id).await
}

#[tauri::command]
async fn test_trigger(shell: State<'_, Shell>, schedule: Schedule, routine_id: Option<String>) -> Answer<Vec<TestResult>> {
    shell.client.test_trigger(&schedule, routine_id.as_deref()).await
}

#[tauri::command]
async fn list_memories(shell: State<'_, Shell>, query: String) -> Answer<Vec<Memory>> {
    shell.client.memories(&query).await
}

#[tauri::command]
async fn add_memory(shell: State<'_, Shell>, memory: NewMemory) -> Answer<Memory> {
    shell.client.add_memory(&memory).await
}

#[tauri::command]
async fn delete_memory(shell: State<'_, Shell>, memory_id: u64) -> Answer {
    shell.client.delete_memory(memory_id).await
}

#[tauri::command]
async fn list_dictionary(shell: State<'_, Shell>) -> Answer<Vec<String>> {
    shell.client.dictionary().await
}

#[tauri::command]
async fn add_dictionary_words(shell: State<'_, Shell>, words: Vec<String>) -> Answer<Vec<String>> {
    shell.client.add_words(&words).await
}

#[tauri::command]
async fn remove_dictionary_word(shell: State<'_, Shell>, word: String) -> Answer {
    shell.client.remove_word(&word).await
}

#[tauri::command]
async fn clean_transcript(shell: State<'_, Shell>, spoken: Transcript) -> Answer<String> {
    shell.client.clean_transcript(&spoken).await
}

#[tauri::command]
async fn synthesize_speech(shell: State<'_, Shell>, provider: PlaybackProvider, text: String) -> Answer<Response> {
    shell.client.speech(provider, &text).await.map(Response::new)
}

#[tauri::command]
async fn search_messages(shell: State<'_, Shell>, query: String, bot_ids: Vec<String>) -> Answer<Found> {
    shell.client.search_messages(&query, &bot_ids).await
}

#[tauri::command]
async fn list_tool_rules(shell: State<'_, Shell>) -> Answer<Vec<ToolRule>> {
    shell.client.tool_rules().await
}

#[tauri::command]
async fn set_tool_rule(shell: State<'_, Shell>, name: String, rule: Option<Rule>) -> Answer {
    shell.client.set_tool_rule(&name, rule).await
}

#[tauri::command]
async fn export_approvals(shell: State<'_, Shell>, format: HistoryFormat) -> Answer<String> {
    shell.client.export_approvals(format).await
}

#[tauri::command]
async fn list_library_files(shell: State<'_, Shell>) -> Answer<LibraryFiles> {
    shell.client.library_files().await
}

#[tauri::command]
async fn preview_library_file(shell: State<'_, Shell>, path: String) -> Answer<FilePreview> {
    shell.client.preview_library_file(&path).await
}

#[tauri::command]
async fn preview_link(shell: State<'_, Shell>, url: String) -> Answer<PreviewAnswer> {
    shell.client.link_preview(&url).await
}

#[tauri::command]
async fn open_page(shell: State<'_, Shell>, page_id: String, version: Option<u32>, theme: Theme) -> Answer<Page> {
    shell.client.page(&page_id, version, theme).await
}

#[tauri::command]
async fn export_page(shell: State<'_, Shell>, page_id: String, version: u32, format: Format) -> Answer<PageFile> {
    shell.client.export_page(&page_id, version, format).await
}

#[tauri::command]
async fn share_page(shell: State<'_, Shell>, page_id: String, is_shared: bool) -> Answer<Option<Share>> {
    shell.client.share_page(&page_id, is_shared).await
}

#[tauri::command]
async fn decision_inbox(shell: State<'_, Shell>) -> Answer<Value> {
    shell.client.call(reqwest::Method::GET, "/v1/decisions", None).await
}

#[tauri::command]
async fn decision_events(shell: State<'_, Shell>, session_id: String, after: u64) -> Answer<Value> {
    let path = agentd::path_of(&["sessions", &session_id, "events"]);
    shell.client.call(reqwest::Method::GET, &format!("{path}?after={after}"), None).await
}

#[tauri::command]
async fn draft_card(shell: State<'_, Shell>, id: String) -> Answer<DraftCard> {
    shell.client.draft_card(&id).await
}

#[tauri::command]
async fn save_draft_card(shell: State<'_, Shell>, id: String, changes: BTreeMap<String, String>) -> Answer<DraftCard> {
    shell.client.save_draft_card(&id, &changes).await
}

#[tauri::command]
async fn review_draft_card(shell: State<'_, Shell>, id: String, draft: Draft, revision: u64) -> Answer<DraftCard> {
    shell.client.review_draft_card(&id, &draft, revision).await
}

#[tauri::command]
async fn send_draft_card(shell: State<'_, Shell>, id: String, draft: Draft, revision: u64) -> Answer<DraftCard> {
    shell.client.send_draft_card(&id, &draft, revision).await
}

#[tauri::command]
async fn discard_draft_card(shell: State<'_, Shell>, id: String) -> Answer<DraftCard> {
    shell.client.discard_draft_card(&id).await
}

#[tauri::command]
async fn save_library_file(app: AppHandle, shell: State<'_, Shell>, path: String) -> Answer<PathBuf> {
    let downloads = downloads_folder(app.path().download_dir().ok(), app.path().home_dir().ok())?;
    shell.client.save_library_file(&path, &downloads).await
}

#[tauri::command]
async fn save_attachment(shell: State<'_, Shell>, name: String, data: String) -> Answer<String> {
    shell.client.save_attachment(&name, &data).await
}

#[tauri::command]
async fn delete_library_file(shell: State<'_, Shell>, path: String) -> Answer {
    shell.client.delete_library_file(&path).await
}

#[tauri::command]
async fn stop_run(shell: State<'_, Shell>, session_id: String, turn_id: String) -> Answer {
    shell.client.stop_run(&session_id, &turn_id).await
}

#[tauri::command]
async fn decide_run(shell: State<'_, Shell>, session_id: String, call_id: String, allow: bool) -> Answer {
    shell.client.decide_run(&session_id, &call_id, decision(allow)).await
}

#[tauri::command]
async fn multi_agent(shell: State<'_, Shell>, action: TeamAction) -> Answer<Value> {
    shell.client.multi_agent(action).await
}

#[tauri::command]
async fn open_session(shell: State<'_, Shell>, bot_id: String, bot_name: String) -> Answer {
    shell.client.open_session(&bot_id, &bot_name).await
}

#[tauri::command]
async fn voice_preflight(shell: State<'_, Shell>, selection: Option<Selection>, voice_call: agentd::VoiceCall) -> Answer {
    let mut body = serde_json::json!({ "voiceCall": voice_call });
    if let Some(model) = selection {
        body["selection"] = serde_json::json!(model);
    }
    shell.client.call(reqwest::Method::POST, "/v1/voice/preflight", Some(body)).await.map(drop)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn send_message(
    shell: State<'_, Shell>,
    bot_id: String,
    bot_name: String,
    turn_id: String,
    text: String,
    selection: Option<Selection>,
    instructions: String,
    voice_call: Option<agentd::VoiceCall>,
) -> Answer {
    let message = Message { turn_id: &turn_id, text: &text, selection: selection.as_ref(), instructions: &instructions };
    match voice_call {
        Some(mode) => shell.client.send_with_voice(&bot_id, &bot_name, &message, Some(mode)).await,
        None => shell.client.send(&bot_id, &bot_name, &message).await,
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum FollowUpAction {
    Read,
    Enqueue { id: String, text: String, selection: Option<Selection> },
    Edit { id: String, text: String },
    Cancel { id: String },
    SetPaused { paused: bool },
}

#[tauri::command]
async fn chat_follow_ups(
    shell: State<'_, Shell>,
    bot_id: String,
    session_id: Option<String>,
    action: FollowUpAction,
) -> Answer<Option<Value>> {
    use reqwest::Method;
    let Some(session) = shell.client.sessions.get(&bot_id) else {
        return if matches!(action, FollowUpAction::Read) {
            Ok(None)
        } else {
            Err(ApiError::Missing("This Bot has no conversation yet.".into()))
        };
    };
    if !matches!(action, FollowUpAction::Read) && session_id.as_deref() != Some(session.as_str()) {
        return Err(ApiError::Refused("This conversation changed. Open it again to see its queue.".into()));
    }
    let path = |tail: Option<&str>| {
        let mut parts = vec!["sessions", session.as_str(), "follow-ups"];
        parts.extend(tail);
        agentd::path_of(&parts)
    };
    let (method, target, body) = match action {
        FollowUpAction::Read => (Method::GET, path(None), None),
        FollowUpAction::Enqueue { id, text, selection } => {
            let mut body = json!({ "id": id, "text": text });
            if let Some(selection) = selection {
                body["selection"] = json!(selection);
            }
            (Method::POST, path(None), Some(body))
        }
        FollowUpAction::Edit { id, text } => (Method::PATCH, path(Some(&id)), Some(json!({ "text": text }))),
        FollowUpAction::Cancel { id } => (Method::DELETE, path(Some(&id)), None),
        FollowUpAction::SetPaused { paused } => (Method::POST, path(Some("state")), Some(json!({ "paused": paused }))),
    };
    shell.client.call(method, &target, body).await.map(Some)
}

#[tauri::command]
async fn provider_overview(shell: State<'_, Shell>) -> Answer<Overview> {
    shell.client.providers().await
}

#[tauri::command]
async fn save_provider_key(shell: State<'_, Shell>, provider: String, value: String) -> Answer<ApiProvider> {
    shell.client.save_key(&provider, &value).await
}

#[tauri::command]
async fn delete_provider_key(shell: State<'_, Shell>, provider: String) -> Answer<ApiProvider> {
    shell.client.delete_key(&provider).await
}

#[tauri::command]
async fn list_skills(shell: State<'_, Shell>) -> Answer<SkillList> {
    shell.client.skills().await
}

#[tauri::command]
async fn load_skill(shell: State<'_, Shell>, slug: String) -> Answer<Skill> {
    shell.client.skill(&slug).await
}

#[tauri::command]
async fn create_skill(shell: State<'_, Shell>, slug: String, text: SkillText) -> Answer<Skill> {
    shell.client.create_skill(&slug, &text).await
}

#[tauri::command]
async fn save_skill(shell: State<'_, Shell>, slug: String, text: SkillText) -> Answer<Skill> {
    shell.client.save_skill(&slug, &text).await
}

#[tauri::command]
async fn delete_skill(shell: State<'_, Shell>, slug: String) -> Answer {
    shell.client.delete_skill(&slug).await
}

#[tauri::command]
async fn list_pulled_skills(shell: State<'_, Shell>) -> Answer<PulledSkills> {
    shell.client.pulled_skills().await
}

#[tauri::command]
async fn refresh_pulled_skills(shell: State<'_, Shell>) -> Answer<PulledSkills> {
    shell.client.refresh_pulled_skills().await
}

#[tauri::command]
async fn load_pulled_skill(shell: State<'_, Shell>, id: String) -> Answer<SkillReview> {
    shell.client.pulled_skill(&id).await
}

#[tauri::command]
async fn decide_pulled_skill(shell: State<'_, Shell>, id: String, decision: SkillDecision) -> Answer<PulledSkills> {
    shell.client.decide_pulled_skill(&id, decision).await
}

#[tauri::command]
async fn box_overview(shell: State<'_, Shell>) -> Answer<Vec<BoxHost>> {
    shell.client.box_hosts().await
}

#[tauri::command]
async fn attach_box_host(shell: State<'_, Shell>, host: Value) -> Answer {
    shell.client.attach_box_host(host).await
}

#[tauri::command]
async fn detach_box_host(shell: State<'_, Shell>, name: String) -> Answer {
    shell.client.detach_box_host(&name).await
}

#[tauri::command]
async fn create_box(shell: State<'_, Shell>, host: String, name: String) -> Answer {
    shell.client.create_box(&host, &name).await
}

#[tauri::command]
async fn start_box(shell: State<'_, Shell>, host: String, name: String) -> Answer {
    shell.client.start_box(&host, &name).await
}

#[tauri::command]
async fn stop_box(shell: State<'_, Shell>, host: String, name: String) -> Answer {
    shell.client.stop_box(&host, &name).await
}

#[tauri::command]
async fn destroy_box(shell: State<'_, Shell>, host: String, name: String) -> Answer {
    shell.client.destroy_box(&host, &name).await
}

#[tauri::command]
async fn connect_box(shell: State<'_, Shell>, host: String, name: String) -> Answer<BoxConnection> {
    shell.client.connect_box(&host, &name).await
}

#[tauri::command]
async fn cloud_view(shell: State<'_, Shell>) -> Answer<CloudView> {
    shell.client.cloud().await
}

#[tauri::command]
async fn act_on_cloud(shell: State<'_, Shell>, action: Value) -> Answer<CloudView> {
    let answer = shell.client.act_on_cloud(action).await?;
    if let Some(page) = answer.open {
        windows::open_web_page(&page);
    }
    Ok(answer.view)
}

#[tauri::command]
async fn connector_overview(shell: State<'_, Shell>) -> Answer<ConnectorOverview> {
    shell.client.connectors().await
}

#[tauri::command]
async fn connector_cli_login(shell: State<'_, Shell>, program: String) -> Answer<CliSignIn> {
    shell.client.connector_cli_login(&program).await
}

#[tauri::command]
async fn add_connector(shell: State<'_, Shell>, connector: Value) -> Answer<Connector> {
    shell.client.add_connector(connector).await
}

#[tauri::command]
async fn update_connector(shell: State<'_, Shell>, name: String, change: Value) -> Answer<Connector> {
    shell.client.update_connector(&name, change).await
}

#[tauri::command]
async fn remove_connector(shell: State<'_, Shell>, name: String) -> Answer {
    shell.client.remove_connector(&name).await
}

#[tauri::command]
async fn remove_connector_account(shell: State<'_, Shell>, name: String, account: String) -> Answer<Connector> {
    shell.client.remove_connector_account(&name, &account).await
}

#[tauri::command]
async fn reconnect_connector(shell: State<'_, Shell>, name: String) -> Answer<Connector> {
    shell.client.reconnect_connector(&name).await
}

#[tauri::command]
async fn check_connector(shell: State<'_, Shell>, name: String) -> Answer<Connector> {
    shell.client.check_connector(&name).await
}

#[tauri::command]
async fn start_connector_login(
    shell: State<'_, Shell>,
    name: String,
    attempt: Option<String>,
    account: Option<String>,
) -> Answer<Connector> {
    let started = shell.client.start_connector_login(&name, attempt.as_deref(), account.as_deref()).await?;
    if let Some(page) = started.github_sign_in_url() {
        windows::open_sign_in(page);
    }
    Ok(started)
}

#[tauri::command]
async fn finish_connector_login(shell: State<'_, Shell>, name: String, callback_url: String) -> Answer<Connector> {
    shell.client.finish_connector_login(&name, &callback_url).await
}

#[tauri::command]
async fn cancel_connector_login(shell: State<'_, Shell>, name: String, attempt: Option<String>) -> Answer<Connector> {
    shell.client.cancel_connector_login(&name, attempt.as_deref()).await
}

#[tauri::command]
async fn byo_clouds(shell: State<'_, Shell>) -> Answer<Vec<Cloud>> {
    shell.client.byo_clouds().await
}

#[tauri::command]
async fn save_cloud_token(shell: State<'_, Shell>, cloud: String, value: String) -> Answer {
    shell.client.save_cloud_token(&cloud, &value).await
}

#[tauri::command]
async fn delete_cloud_token(shell: State<'_, Shell>, cloud: String) -> Answer {
    shell.client.delete_cloud_token(&cloud).await
}

#[tauri::command]
async fn create_cloud_box(shell: State<'_, Shell>, cloud: String, spec: Value) -> Answer {
    shell.client.create_cloud_box(&cloud, spec).await
}

#[tauri::command]
async fn start_cloud_box(shell: State<'_, Shell>, cloud: String, name: String) -> Answer {
    shell.client.start_cloud_box(&cloud, &name).await
}

#[tauri::command]
async fn stop_cloud_box(shell: State<'_, Shell>, cloud: String, name: String) -> Answer {
    shell.client.stop_cloud_box(&cloud, &name).await
}

#[tauri::command]
async fn destroy_cloud_box(shell: State<'_, Shell>, cloud: String, name: String) -> Answer {
    shell.client.destroy_cloud_box(&cloud, &name).await
}

#[tauri::command]
async fn connect_cloud_box(shell: State<'_, Shell>, cloud: String, name: String) -> Answer<CloudBoxConnection> {
    shell.client.connect_cloud_box(&cloud, &name).await
}

#[tauri::command]
async fn vault_overview(shell: State<'_, Shell>) -> Answer<VaultOverview> {
    shell.client.vault().await
}

#[tauri::command]
async fn add_vault_entry(shell: State<'_, Shell>, entry: Value) -> Answer {
    shell.client.add_vault_entry(entry).await
}

#[tauri::command]
async fn update_vault_entry(shell: State<'_, Shell>, id: String, change: Value) -> Answer {
    shell.client.update_vault_entry(&id, change).await
}

#[tauri::command]
async fn delete_vault_entry(shell: State<'_, Shell>, id: String) -> Answer {
    shell.client.delete_vault_entry(&id).await
}

#[tauri::command]
async fn test_vault_key(shell: State<'_, Shell>, id: String) -> Answer<KeyTest> {
    shell.client.test_vault_key(&id).await
}

#[tauri::command]
async fn vault_code(shell: State<'_, Shell>, id: String) -> Answer<LoginCode> {
    shell.client.vault_code(&id).await
}

#[tauri::command]
async fn preview_vault_import(shell: State<'_, Shell>, text: String) -> Answer<ImportPreview> {
    shell.client.preview_vault_import(&text).await
}

#[tauri::command]
async fn import_to_vault(shell: State<'_, Shell>, text: String, rows: Vec<u32>, replace: Vec<u32>) -> Answer<Saved> {
    shell.client.import_to_vault(&text, &rows, &replace).await
}

#[tauri::command]
async fn back_up_vault(shell: State<'_, Shell>, passphrase: String) -> Answer<String> {
    shell.client.back_up_vault(&passphrase).await
}

#[tauri::command]
async fn restore_vault(shell: State<'_, Shell>, bundle: String, passphrase: String) -> Answer<Saved> {
    shell.client.restore_vault(&bundle, &passphrase).await
}

#[tauri::command]
async fn google_overview(shell: State<'_, Shell>) -> Answer<GoogleOverview> {
    shell.client.google().await
}

#[tauri::command]
async fn start_google_login(shell: State<'_, Shell>, service: String, account: Option<String>, attempt: String) -> Answer<GoogleOverview> {
    let started = shell.client.start_google_login(&service, account.as_deref(), &attempt).await?;
    if let Some(page) = started.sign_in_url() {
        windows::open_sign_in(page);
    }
    Ok(started)
}

#[tauri::command]
async fn cancel_google_login(shell: State<'_, Shell>, attempt: Option<String>) -> Answer<GoogleOverview> {
    shell.client.cancel_google_login(attempt.as_deref()).await
}

#[tauri::command]
async fn set_google_default(shell: State<'_, Shell>, service: String, account: String) -> Answer<GoogleOverview> {
    shell.client.set_google_default(&service, &account).await
}

#[tauri::command]
async fn remove_google_account(shell: State<'_, Shell>, service: String, account: String) -> Answer {
    shell.client.remove_google_account(&service, &account).await
}

#[tauri::command]
async fn slack_overview(shell: State<'_, Shell>) -> Answer<SlackOverview> {
    shell.client.slack().await
}

#[tauri::command]
async fn connect_slack(shell: State<'_, Shell>, workspace: Value) -> Answer {
    shell.client.connect_slack(workspace).await
}

#[tauri::command]
async fn remove_slack_workspace(shell: State<'_, Shell>, workspace: String) -> Answer {
    shell.client.remove_slack_workspace(&workspace).await
}

#[tauri::command]
async fn set_slack_delivery(shell: State<'_, Shell>, workspace: String, channels: Vec<String>) -> Answer {
    shell.client.set_slack_delivery(&workspace, &channels).await
}

#[tauri::command]
async fn add_slack_trigger(shell: State<'_, Shell>, trigger: Value) -> Answer {
    shell.client.add_slack_trigger(trigger).await
}

#[tauri::command]
async fn update_slack_trigger(shell: State<'_, Shell>, id: String, change: Value) -> Answer {
    shell.client.update_slack_trigger(&id, change).await
}

#[tauri::command]
async fn remove_slack_trigger(shell: State<'_, Shell>, id: String) -> Answer {
    shell.client.remove_slack_trigger(&id).await
}

#[tauri::command]
async fn login_status(shell: State<'_, Shell>, provider: Cli) -> Answer<Option<Login>> {
    shell.client.login(provider).await
}

#[tauri::command]
async fn start_login(shell: State<'_, Shell>, provider: Cli, method: LoginMethod) -> Answer<Option<Login>> {
    shell.client.start_login(provider, method).await
}

#[tauri::command]
async fn submit_login_code(shell: State<'_, Shell>, provider: Cli, code: String) -> Answer<Option<Login>> {
    shell.client.submit_login_code(provider, &code).await
}

#[tauri::command]
async fn cancel_login(shell: State<'_, Shell>, provider: Cli) -> Answer<Option<Login>> {
    shell.client.cancel_login(provider).await
}

#[tauri::command]
async fn install_status(shell: State<'_, Shell>, provider: Cli) -> Answer<Option<Install>> {
    shell.client.install(provider).await
}

#[tauri::command]
async fn start_install(shell: State<'_, Shell>, provider: Cli) -> Answer<Option<Install>> {
    shell.client.start_install(provider).await
}

#[tauri::command]
async fn cancel_install(shell: State<'_, Shell>, provider: Cli) -> Answer<Option<Install>> {
    shell.client.cancel_install(provider).await
}

#[tauri::command]
async fn collect_diagnostics(shell: State<'_, Shell>, connection: State<'_, Arc<Connection>>) -> Answer<String> {
    let local =
        connection.local_daemon.as_ref().ok_or_else(|| ApiError::Refused("Local diagnostics are unavailable in Orbit Home.".into()))?;
    let launch = shell.launch.as_ref().ok_or_else(|| ApiError::Unreachable("agentd was not found on this computer".to_owned()))?;
    launch.diagnostics(local, &connection.data.join("agentd.log")).await
}

#[tauri::command]
async fn stop_turn(shell: State<'_, Shell>, bot_id: String, turn_id: String) -> Answer {
    shell.client.stop(&bot_id, &turn_id).await
}

#[tauri::command]
async fn decide(shell: State<'_, Shell>, bot_id: String, call_id: String, allow: bool) -> Answer {
    shell.client.decide(&bot_id, &call_id, decision(allow)).await
}

#[tauri::command]
async fn settle_question_card(shell: State<'_, Shell>, id: String, is_run: bool, call_id: String, settlement: Value) -> Answer {
    shell.client.settle_question_card(&id, is_run, &call_id, settlement).await
}

#[tauri::command]
async fn forget_bot(shell: State<'_, Shell>, bot_id: String) -> Answer {
    shell.client.forget(&bot_id).await
}

#[tauri::command]
async fn reset_conversations(shell: State<'_, Shell>) -> Answer {
    shell.client.forget_all().await
}

#[tauri::command]
async fn answer_vault_form(
    shell: State<'_, Shell>,
    conversation: String,
    is_run: bool,
    call_id: String,
    values: Option<HashMap<String, String>>,
) -> Answer {
    let session = if is_run { conversation } else { shell.client.session_of(&conversation)? };
    shell.client.answer_vault_form(&session, &call_id, values).await
}

#[tauri::command]
async fn sync_desktop(app: AppHandle, shell: State<'_, Shell>, desktop: Desktop) -> Answer {
    let new_layout = desktop.layout != shell.desktop.borrow().layout;
    if new_layout && let Some(window) = app.get_webview_window(QUICK_CHAT) {
        let _ = window.destroy();
    }
    shell.desktop.send_replace(desktop);
    Ok(())
}

#[tauri::command]
async fn looking_at(shell: State<'_, Shell>, bot_id: String) -> Answer {
    *shell.in_quick_chat.lock().unwrap() = Some(bot_id);
    Ok(())
}

#[tauri::command]
async fn notify(app: AppHandle, shell: State<'_, Shell>, notice: Notice) -> Answer {
    let quick_chat_focused = app.get_webview_window(QUICK_CHAT).is_some_and(|window| window.is_focused().unwrap_or(false));
    let seen = quick_chat_focused && shell.in_quick_chat.lock().unwrap().as_ref() == Some(&notice.thread_id);
    if seen {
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

#[tauri::command]
async fn ask_about_screen(shell: State<'_, Shell>, question: Question) -> Answer<Value> {
    shell.point_and_chat.ask(&shell.client, &question).await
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
    hyprland: Option<Report>,
    open_at_login: Option<bool>,
}

#[tauri::command]
async fn desktop_status(shell: State<'_, Shell>) -> Answer<Status> {
    let agentd = match &*shell.client.link().borrow() {
        Link::Connecting => Agentd::Connecting,
        Link::Connected(endpoint) => Agentd::Connected { url: endpoint.url.clone() },
        Link::Unavailable(reason) => Agentd::Unavailable { reason: reason.clone() },
    };
    let layout = shell.desktop.borrow().layout;
    let hyprland = async {
        match &shell.hyprland {
            Some(hyprland) => Some(hyprland.report(layout).await),
            None => None,
        }
    };
    let (notifications, hyprland) = tokio::join!(shell.notifier.server(), hyprland);
    let shortcut = shell.shortcut.borrow().clone();
    let tray_shown = *shell.tray.borrow();
    let open_at_login = shell.autostart.is_on().inspect_err(|error| eprintln!("orbit: {error}")).ok();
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
async fn check_for_update(app: AppHandle, channel: ReleaseChannel) -> Result<Option<Offer>, Problem> {
    updater::check(&updater::for_channel(&app, channel)?).await
}

#[tauri::command]
async fn install_update(app: AppHandle, channel: ReleaseChannel, version: String, progress: Channel<Progress>) -> Result<(), Problem> {
    updater::install(&updater::for_channel(&app, channel)?, &version, |step| drop(progress.send(step))).await?;
    app.restart()
}

#[tauri::command]
async fn detect_hardware() -> Answer<Hardware> {
    Ok(hardware::detect(Path::new("/")))
}

#[tauri::command]
async fn voice_status(shell: State<'_, Shell>, engine: Engine) -> Answer<voice::Status> {
    Ok(shell.voice.status(&engine).await)
}

#[tauri::command]
async fn download_model(shell: State<'_, Shell>, id: String, progress: Channel<downloads::Progress>) -> Answer {
    shell.voice.install(&id, |step| drop(progress.send(step))).await.map_err(ApiError::Refused)
}

#[tauri::command]
fn cancel_download(shell: State<'_, Shell>) {
    shell.voice.downloads.cancel();
}

#[tauri::command]
fn kokoro_installed(shell: State<'_, Shell>) -> bool {
    shell.kokoro.installed()
}

#[tauri::command]
async fn prepare_kokoro(shell: State<'_, Shell>) -> Answer {
    shell.kokoro.prepare().await.map_err(ApiError::Refused)
}

#[tauri::command]
async fn install_kokoro(shell: State<'_, Shell>, progress: Channel<downloads::Progress>) -> Answer {
    shell.kokoro.install(|step| drop(progress.send(step))).await.map_err(ApiError::Refused)
}

#[tauri::command]
fn cancel_kokoro(shell: State<'_, Shell>) {
    shell.kokoro.cancel();
}

#[tauri::command]
async fn remove_kokoro(shell: State<'_, Shell>) -> Answer {
    shell.kokoro.remove().await.map_err(ApiError::Refused)
}

#[tauri::command]
async fn speak_kokoro(shell: State<'_, Shell>, text: String) -> Answer<Response> {
    shell.kokoro.speak(&text).await.map(Response::new).map_err(ApiError::Refused)
}

#[tauri::command]
async fn adopt_model(shell: State<'_, Shell>, path: String) -> Answer<Adopted> {
    shell.voice.downloads.adopt(&path).await.map_err(ApiError::Refused)
}

#[tauri::command]
async fn speech_providers(shell: State<'_, Shell>) -> Answer<Vec<SpeechProvider>> {
    shell.client.speech_providers().await
}

#[tauri::command]
async fn save_speech_key(shell: State<'_, Shell>, provider: String, value: String) -> Answer<SpeechProvider> {
    shell.client.save_speech_key(&provider, &value).await
}

#[tauri::command]
async fn delete_speech_key(shell: State<'_, Shell>, provider: String) -> Answer<SpeechProvider> {
    shell.client.delete_speech_key(&provider).await
}

#[tauri::command]
async fn list_microphones(shell: State<'_, Shell>) -> Answer<Vec<Microphone>> {
    shell.voice.microphones().await.map_err(ApiError::Refused)
}

#[tauri::command]
async fn start_microphone_test(shell: State<'_, Shell>, id: u32, microphones: Vec<String>) -> Answer {
    shell.voice.start_test(id, &microphones).await.map_err(ApiError::Refused)
}

#[tauri::command]
async fn finish_microphone_test(shell: State<'_, Shell>, id: u32) -> Answer<Response> {
    shell.voice.finish_test(id).await.map(Response::new).map_err(ApiError::Refused)
}

#[tauri::command]
async fn start_dictation(shell: State<'_, Shell>, id: u32, engine: Engine, microphones: Vec<String>, levels: Channel<f32>) -> Answer {
    shell
        .voice
        .start(id, engine, &microphones, move |level| {
            let _ = levels.send(level);
        })
        .await
        .map_err(ApiError::Refused)
}

#[tauri::command]
async fn finish_dictation(shell: State<'_, Shell>, id: u32) -> Answer<String> {
    shell.voice.finish(id).await.map_err(ApiError::Refused)
}

#[tauri::command]
fn cancel_dictation(shell: State<'_, Shell>, id: u32) {
    shell.voice.cancel(id);
}

#[tauri::command]
async fn start_voice_call(
    shell: State<'_, Shell>,
    id: u32,
    engine: Engine,
    microphones: Vec<String>,
    events: Channel<CallEvent>,
) -> Answer<bool> {
    shell.voice.start_call(id, engine, &microphones, move |event| events.send(event).is_ok()).await.map_err(ApiError::Refused)
}

#[tauri::command]
async fn stop_voice_call(shell: State<'_, Shell>, id: u32) -> Answer {
    shell.voice.stop_call(id).await;
    Ok(())
}

#[tauri::command]
fn mute_voice_call(shell: State<'_, Shell>, id: u32, muted: bool) {
    shell.voice.mute_call(id, muted);
}

#[cfg(test)]
mod home_commands {
    use super::*;
    use tauri::{
        WebviewWindowBuilder,
        ipc::{CallbackFn, InvokeBody},
        test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder},
        webview::InvokeRequest,
    };

    #[test]
    fn main_can_submit_the_move_flag_and_other_windows_cannot_sign_in() {
        let root = tempfile::tempdir().unwrap();
        let connection = Connection::open(root.path().into(), root.path().join("agentd")).unwrap();
        let app = mock_builder()
            .manage(Arc::new(connection))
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
                        url: "tauri://localhost".parse().unwrap(),
                        body: InvokeBody::Json(args),
                        headers: Default::default(),
                        invoke_key: INVOKE_KEY.to_owned(),
                    },
                )
            };
            let status: Value = call("home_status", json!({})).unwrap().deserialize().unwrap();
            assert_eq!(status, json!({"kind":"local"}));
            if label == "main" {
                let home = json!({"generation":1,"target":{"Home":{"server":"https://orbit.test","device":{
                    "account":{"id":"test","email":"me@example.test"},"token":"test-token"
                }}}});
                crate::store::replace_file(&root.path().join("home.json"), &home.to_string()).unwrap();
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
}
