//! Runs the updater with Skydocked's own configuration against a local release server.
//!
//! `tauri signer sign` made the signatures in `updater/`, like in the release workflow. Nobody kept the private keys,
//! so the signed text below keeps the old app name.

use std::{fs, path::PathBuf, time::Duration};

use base64::{Engine, prelude::BASE64_STANDARD};
use serde_json::{Value, json};
use skydocked_desktop::updater::{self, Offer, Progress, ReleaseChannel, Trouble};
use tauri::{
    App,
    test::{MockRuntime, mock_builder, mock_context, noop_assets},
};
use tauri_plugin_updater::{Config, Error, Update, Updater, UpdaterExt};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

const TARGET: &str = "linux-x86_64-appimage";

const INSTALLED: &[u8] = b"the installed Skydocked";
const SKYDOCKED_1_2_0: &[u8] = b"\x7fELF stands in for Orbit 1.2.0, padded to the size of an ELF header.";
const SKYDOCKED_1_0_0: &[u8] = b"\x7fELF stands in for Orbit 1.0.0, padded to the size of an ELF header.";

const PUBLIC_KEY: &str = include_str!("updater/skydocked.pub");
const SIGNATURE: &str = include_str!("updater/1.2.0.sig");
const SIGNATURE_BY_OTHER_KEY: &str = include_str!("updater/1.2.0-by-other-key.sig");
const SIGNATURE_WITHOUT_VERSION: &str = include_str!("updater/1.2.0-without-version.sig");
const SIGNATURE_OF_1_0_0: &str = include_str!("updater/1.0.0.sig");

/// An installed Skydocked that finds `manifest` and `package` on the release server.
struct Skydocked {
    updater: Updater,
    program: PathBuf,
    url: String,
    _home: tempfile::TempDir,
}

impl Skydocked {
    async fn new(installed: &str, public_key: Option<&str>, mut manifest: Value, package: &[u8]) -> Self {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", server.local_addr().unwrap());
        if let Some(link) = manifest.pointer_mut(&format!("/platforms/{TARGET}/url")).filter(|link| link.is_null()) {
            *link = json!(format!("{url}/package"));
        }
        let manifest = manifest.as_str().map_or_else(|| manifest.to_string(), str::to_owned);
        tokio::spawn(serve(server, manifest.into_bytes(), package.to_vec()));

        let home = tempfile::tempdir().unwrap();
        let program = home.path().join("Skydocked.AppImage");
        fs::write(&program, INSTALLED).unwrap();

        let app = app(installed, shipped_config());
        let mut updater = app.updater_builder().target(TARGET).executable_path(&program).no_proxy();
        if let Some(key) = public_key {
            updater = updater.pubkey(key);
        }
        let updater = updater.endpoints(vec![format!("{url}/latest.json").parse().unwrap()]).unwrap().build().unwrap();
        Self { updater, program, url, _home: home }
    }

    async fn offer(&self) -> Update {
        self.updater.check().await.unwrap().expect("the release is newer")
    }

    fn program(&self) -> Vec<u8> {
        fs::read(&self.program).unwrap()
    }
}

async fn serve(server: TcpListener, manifest: Vec<u8>, package: Vec<u8>) {
    while let Ok((mut stream, _)) = server.accept().await {
        let mut request = Vec::new();
        while !request.ends_with(b"\r\n\r\n") {
            request.push(stream.read_u8().await.unwrap());
        }
        let (status, body) = if request.starts_with(b"GET /latest.json ") {
            ("200 OK", &manifest[..])
        } else if request.starts_with(b"GET /package ") {
            ("200 OK", &package[..])
        } else {
            ("404 Not Found", &b""[..])
        };
        let head = format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
        stream.write_all(&[head.as_bytes(), body].concat()).await.unwrap();
    }
}

fn app(installed: &str, updater: Value) -> App<MockRuntime> {
    let mut context = mock_context::<MockRuntime, _>(noop_assets());
    context.package_info_mut().version = installed.parse().unwrap();
    context.config_mut().plugins.0.insert("updater".to_owned(), updater);
    mock_builder().plugin(tauri_plugin_updater::Builder::new().build()).build(context).unwrap()
}

fn updater_at(endpoint: &str) -> Updater {
    let app = app("1.1.0", shipped_config());
    app.updater_builder().target(TARGET).pubkey(PUBLIC_KEY).no_proxy().endpoints(vec![endpoint.parse().unwrap()]).unwrap().build().unwrap()
}

fn shipped_config() -> Value {
    let mut config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    config["plugins"]["updater"].take()
}

/// The layout that the release workflow writes. The server fills in the address of the package.
fn manifest(version: &str, signature: &str) -> Value {
    json!({
        "version": version,
        "pub_date": "2026-12-20T10:00:00Z",
        "platforms": { TARGET: { "url": null, "signature": signature } },
    })
}

fn decode(text: &str) -> Vec<u8> {
    BASE64_STANDARD.decode(text).unwrap()
}

/// The key ID follows the two bytes that name the algorithm, in the second line of a key and of a signature.
fn with_the_key_id_of(public_key: &str, signature: &str) -> String {
    let second_line = |file: &str| String::from_utf8(decode(file)).unwrap().lines().nth(1).unwrap().to_owned();
    let line = second_line(signature);
    let mut forged = decode(&line);
    forged[2..10].copy_from_slice(&decode(&second_line(public_key))[2..10]);
    let text = String::from_utf8(decode(signature)).unwrap();
    BASE64_STANDARD.encode(text.replace(&line, &BASE64_STANDARD.encode(forged)))
}

fn with_the_version_changed(signature: &str, from: &str, to: &str) -> String {
    let text = String::from_utf8(decode(signature)).unwrap();
    let changed = text.replace(&format!("version:{from}"), &format!("version:{to}"));
    assert_ne!(changed, text);
    BASE64_STANDARD.encode(changed)
}

async fn refusal(public_key: Option<&str>, version: &str, signature: &str, package: &[u8]) -> Error {
    let skydocked = Skydocked::new("1.1.0", public_key, manifest(version, signature), package).await;
    let error = skydocked.offer().await.download_and_install(|_, _| {}, || {}).await.expect_err("the package must be refused");
    assert_eq!(skydocked.program(), INSTALLED, "a refused package must not replace Skydocked");
    error
}

#[tokio::test]
async fn a_signed_newer_appimage_is_verified_and_only_installed_on_linux() {
    let skydocked = Skydocked::new("1.1.0", Some(PUBLIC_KEY), manifest("1.2.0", SIGNATURE), SKYDOCKED_1_2_0).await;
    let update = skydocked.offer().await;
    assert_eq!((update.current_version.as_str(), update.version.as_str()), ("1.1.0", "1.2.0"));
    let package = update.download(|_, _| {}, || {}).await.unwrap();
    assert_eq!(package, SKYDOCKED_1_2_0);
    let installed = update.install(package);
    if cfg!(windows) {
        assert!(matches!(installed, Err(Error::InvalidUpdaterFormat)));
        assert_eq!(skydocked.program(), INSTALLED);
    } else {
        installed.unwrap();
        assert_eq!(skydocked.program(), SKYDOCKED_1_2_0);
    }
}

#[tokio::test]
async fn a_package_that_does_not_match_its_signature_is_refused() {
    let changed = [SKYDOCKED_1_2_0, b"!"].concat();
    let cut = &SKYDOCKED_1_2_0[..SKYDOCKED_1_2_0.len() - 1];
    for package in [&changed, cut, SKYDOCKED_1_0_0, b""] {
        let error = refusal(Some(PUBLIC_KEY), "1.2.0", SIGNATURE, package).await;
        assert_eq!(format!("{error:?}"), "Minisign(InvalidSignature)");
    }
}

#[tokio::test]
async fn a_package_that_changes_after_the_download_is_refused() {
    let skydocked = Skydocked::new("1.1.0", Some(PUBLIC_KEY), manifest("1.2.0", SIGNATURE), SKYDOCKED_1_2_0).await;
    let update = skydocked.offer().await;
    let mut package = update.download(|_, _| {}, || {}).await.unwrap();
    *package.last_mut().unwrap() ^= 1;
    assert!(matches!(update.install(package), Err(Error::Minisign(_))));
    assert_eq!(skydocked.program(), INSTALLED);
}

#[tokio::test]
async fn a_missing_or_unreadable_signature_is_refused() {
    let half = &SIGNATURE[..SIGNATURE.len() / 2 / 4 * 4];
    for signature in ["", "not base64!", &BASE64_STANDARD.encode("not a signature"), half] {
        let error = refusal(Some(PUBLIC_KEY), "1.2.0", signature, SKYDOCKED_1_2_0).await;
        assert!(matches!(error, Error::Minisign(_) | Error::Base64(_)), "{signature:?}: {error:?}");
    }
}

#[tokio::test]
async fn a_signature_by_another_key_is_refused() {
    let error = refusal(Some(PUBLIC_KEY), "1.2.0", SIGNATURE_BY_OTHER_KEY, SKYDOCKED_1_2_0).await;
    assert_eq!(format!("{error:?}"), "Minisign(UnexpectedKeyId)");

    let forged = with_the_key_id_of(PUBLIC_KEY, SIGNATURE_BY_OTHER_KEY);
    let error = refusal(Some(PUBLIC_KEY), "1.2.0", &forged, SKYDOCKED_1_2_0).await;
    assert_eq!(format!("{error:?}"), "Minisign(InvalidSignature)");
}

#[tokio::test]
async fn the_key_in_the_shipped_configuration_does_not_accept_the_test_key() {
    refusal(None, "1.2.0", SIGNATURE, SKYDOCKED_1_2_0).await;
}

#[tokio::test]
async fn an_old_package_announced_as_a_new_version_is_refused() {
    let error = refusal(Some(PUBLIC_KEY), "1.2.0", SIGNATURE_OF_1_0_0, SKYDOCKED_1_0_0).await;
    assert!(
        matches!(&error, Error::SignedVersionMismatch { signed, announced } if (signed.as_str(), announced.as_str()) == ("1.0.0", "1.2.0")),
        "{error:?}"
    );

    let relabelled = with_the_version_changed(SIGNATURE_OF_1_0_0, "1.0.0", "1.2.0");
    let error = refusal(Some(PUBLIC_KEY), "1.2.0", &relabelled, SKYDOCKED_1_0_0).await;
    assert_eq!(format!("{error:?}"), "Minisign(InvalidSignature)");
}

#[tokio::test]
async fn a_signature_that_names_no_version_is_refused() {
    let error = refusal(Some(PUBLIC_KEY), "1.2.0", SIGNATURE_WITHOUT_VERSION, SKYDOCKED_1_2_0).await;
    assert!(matches!(error, Error::MissingSignedVersion), "{error:?}");
}

#[tokio::test]
async fn only_a_newer_version_is_offered() {
    for (installed, released, offered) in [
        ("0.2.1-preview.99.1", "0.2.1-rolling.nightly.100.1", true),
        ("0.2.1-rolling.nightly.100.1", "0.2.1", true),
        ("1.1.9", "1.2.0", true),
        ("1.9.0", "1.10.0", true),
        ("1.1.0", "v1.2.0", true),
        ("1.2.0-beta.3", "1.2.0", true),
        ("1.2.0-beta.9", "1.2.0-beta.10", true),
        ("1.2.0", "1.2.0", false),
        ("1.2.1", "1.2.0", false),
        ("1.10.0", "1.9.0", false),
        ("2.0.0", "1.2.0", false),
        ("1.2.0", "1.2.0-beta.3", false),
    ] {
        let skydocked = Skydocked::new(installed, Some(PUBLIC_KEY), manifest(released, SIGNATURE), SKYDOCKED_1_2_0).await;
        let update = skydocked.updater.check().await.unwrap();
        assert_eq!(update.is_some(), offered, "{released} for an installed {installed}");
    }
}

#[tokio::test]
async fn a_malformed_manifest_offers_nothing() {
    let edited = |edit: fn(&mut Value)| {
        let mut manifest = manifest("1.2.0", SIGNATURE);
        edit(&mut manifest);
        manifest
    };
    for (problem, manifest) in [
        ("is not JSON", json!("<html>")),
        ("is empty", json!({})),
        ("has no version", edited(|manifest| drop(manifest.as_object_mut().unwrap().remove("version")))),
        ("has a short version", edited(|manifest| manifest["version"] = json!("1.2"))),
        ("has a version with a space", edited(|manifest| manifest["version"] = json!("1.2.0 "))),
        ("has a numeric version", edited(|manifest| manifest["version"] = json!(2))),
        ("has a date without a time", edited(|manifest| manifest["pub_date"] = json!("2026-12-20"))),
        ("has no packages", edited(|manifest| drop(manifest.as_object_mut().unwrap().remove("platforms")))),
        ("has no package for this computer", edited(|manifest| manifest["platforms"] = json!({}))),
        ("has a package without a signature", edited(|manifest| manifest["platforms"][TARGET] = json!({ "url": "https://example.com" }))),
        ("has a package without an address", edited(|manifest| manifest["platforms"][TARGET] = json!({ "signature": SIGNATURE }))),
        ("has a package with a broken address", edited(|manifest| manifest["platforms"][TARGET]["url"] = json!("Skydocked.AppImage"))),
    ] {
        let skydocked = Skydocked::new("1.1.0", Some(PUBLIC_KEY), manifest, SKYDOCKED_1_2_0).await;
        assert!(skydocked.updater.check().await.is_err(), "a manifest that {problem}");
    }
}

#[test]
fn the_shipped_configuration_requires_a_trusted_https_connection() {
    let config: Config = serde_json::from_value(shipped_config()).unwrap();
    assert!(!config.endpoints.is_empty());
    assert!(config.endpoints.iter().all(|endpoint| endpoint.scheme() == "https"));
    assert!(!config.dangerous_insecure_transport_protocol);
    assert!(!config.dangerous_accept_invalid_certs);
    assert!(!config.dangerous_accept_invalid_hostnames);
}

#[test]
fn each_channel_reads_its_own_manifest() {
    let config: Config = serde_json::from_value(shipped_config()).unwrap();
    assert_eq!(config.endpoints, [ReleaseChannel::Stable.endpoint()]);
    #[cfg(windows)]
    assert_eq!(ReleaseChannel::Nightly.endpoint().as_str(), "https://github.com/l0cky12/Skydocked/releases/download/nightly/windows.json");
    #[cfg(not(windows))]
    assert_eq!(ReleaseChannel::Nightly.endpoint().as_str(), "https://github.com/l0cky12/Skydocked/releases/download/nightly/latest.json");
}

#[test]
fn a_build_without_a_real_public_key_checks_no_channel() {
    let mut signed = shipped_config();
    signed["pubkey"] = json!(PUBLIC_KEY);
    for channel in [ReleaseChannel::Stable, ReleaseChannel::Nightly] {
        let unsigned = app("1.1.0", shipped_config());
        let problem = updater::for_channel(unsigned.handle(), channel).err().expect("a build without a real key must refuse");
        assert_eq!(problem.kind, Trouble::Unconfigured);
        let configured = updater::for_channel(app("1.1.0", signed.clone()).handle(), channel);
        if cfg!(target_os = "linux") {
            // The mock runs outside an AppImage. A configured build reaches the package check.
            assert!(configured.err().unwrap().message.contains("AppImage"));
        } else if cfg!(windows) && (channel == ReleaseChannel::Nightly) != cfg!(feature = "nightly") {
            assert_eq!(configured.err().unwrap().kind, Trouble::Changed);
        } else {
            assert!(configured.is_ok());
        }
    }
}

#[tokio::test]
async fn a_check_offers_a_newer_release_with_its_notes() {
    let mut release = manifest("1.2.0", SIGNATURE);
    release["notes"] = json!("Faster start.\n\n- The tray remembers its place");
    let skydocked = Skydocked::new("1.1.0", Some(PUBLIC_KEY), release, SKYDOCKED_1_2_0).await;
    let offer = Offer {
        version: "1.2.0".to_owned(),
        notes: "Faster start.\n\n- The tray remembers its place".to_owned(),
        date: Some("2026-12-20T10:00:00Z".to_owned()),
    };
    assert_eq!(updater::check(&skydocked.updater).await.unwrap(), Some(offer));
}

#[tokio::test]
async fn a_check_offers_nothing_older_or_equal() {
    for released in ["1.1.0", "1.0.9"] {
        let skydocked = Skydocked::new("1.1.0", Some(PUBLIC_KEY), manifest(released, SIGNATURE), SKYDOCKED_1_2_0).await;
        assert_eq!(updater::check(&skydocked.updater).await.unwrap(), None, "{released}");
    }
}

#[tokio::test]
async fn a_check_tells_a_missing_manifest_from_no_connection() {
    let skydocked = Skydocked::new("1.1.0", Some(PUBLIC_KEY), manifest("1.2.0", SIGNATURE), SKYDOCKED_1_2_0).await;
    let missing = updater::check(&updater_at(&format!("{}/download/nightly/latest.json", skydocked.url))).await.unwrap_err();
    assert_eq!(missing.kind, Trouble::Unpublished, "{}", missing.message);

    let closed = TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap();
    let offline = updater::check(&updater_at(&format!("http://{closed}/latest.json"))).await.unwrap_err();
    assert_eq!(offline.kind, Trouble::Offline, "{}", offline.message);
}

#[tokio::test]
async fn an_install_reports_progress_and_replaces_skydocked() {
    let skydocked = Skydocked::new("1.1.0", Some(PUBLIC_KEY), manifest("1.2.0", SIGNATURE), SKYDOCKED_1_2_0).await;
    let mut steps = Vec::new();
    let installed = updater::install(&skydocked.updater, "1.2.0", |step| steps.push(step)).await;
    let size = SKYDOCKED_1_2_0.len() as u64;
    assert_eq!(steps.last(), Some(&Progress { done: size, total: Some(size) }));
    if cfg!(windows) {
        assert_eq!(installed.unwrap_err().message, Error::InvalidUpdaterFormat.to_string());
        assert_eq!(skydocked.program(), INSTALLED);
    } else {
        installed.unwrap();
        assert_eq!(skydocked.program(), SKYDOCKED_1_2_0);
    }
}

#[tokio::test]
async fn an_install_refuses_an_unsigned_or_wrongly_signed_release() {
    for (signature, package) in [
        ("", SKYDOCKED_1_2_0),
        (SIGNATURE_BY_OTHER_KEY, SKYDOCKED_1_2_0),
        (SIGNATURE_WITHOUT_VERSION, SKYDOCKED_1_2_0),
        (SIGNATURE, SKYDOCKED_1_0_0),
    ] {
        let skydocked = Skydocked::new("1.1.0", Some(PUBLIC_KEY), manifest("1.2.0", signature), package).await;
        let problem = updater::install(&skydocked.updater, "1.2.0", |_| {}).await.unwrap_err();
        assert_eq!(problem.kind, Trouble::Signature, "{signature:?}: {}", problem.message);
        assert_eq!(skydocked.program(), INSTALLED);
    }
}

#[tokio::test]
async fn an_install_refuses_a_release_other_than_the_one_the_user_read() {
    let skydocked = Skydocked::new("1.1.0", Some(PUBLIC_KEY), manifest("1.3.0", SIGNATURE), SKYDOCKED_1_2_0).await;
    let problem = updater::install(&skydocked.updater, "1.2.0", |_| {}).await.unwrap_err();
    assert_eq!(problem.kind, Trouble::Changed);
    assert_eq!(skydocked.program(), INSTALLED);
}

#[tokio::test]
async fn preview_stages_then_activates_offline_and_keeps_the_old_image() {
    let skydocked = Skydocked::new("1.1.0", Some(PUBLIC_KEY), manifest("1.2.0", SIGNATURE), SKYDOCKED_1_2_0).await;
    let path = skydocked.program.with_extension("pending");
    let mut done = 0;
    let offer = updater::stage(&skydocked.updater, &path, "1.2.0", |progress| done = progress.done).await.unwrap();
    assert_eq!(done as usize, SKYDOCKED_1_2_0.len());
    assert_eq!(skydocked.program(), INSTALLED);
    let offline = updater_at("http://127.0.0.1:1/latest.json");
    assert_eq!(updater::cached(&offline, &path).unwrap(), Some(offer));
    assert_eq!(
        updater::activate(&offline, &path, &skydocked.program, "1.3.0", async |_| panic!()).await.unwrap_err().kind,
        Trouble::Changed
    );
    assert_eq!(skydocked.program(), INSTALLED);
    let failed =
        updater::activate(&offline, &path, &skydocked.program, "1.2.0", async |_| Err(std::io::Error::other("migration failed").into()))
            .await;
    assert!(failed.is_err());
    assert_eq!(skydocked.program(), INSTALLED);
    assert!(path.exists());
    updater::activate(&offline, &path, &skydocked.program, "1.2.0", async |candidate| {
        assert_eq!(fs::read(candidate).unwrap(), SKYDOCKED_1_2_0);
        Ok(())
    })
    .await
    .unwrap();
    assert_eq!(skydocked.program(), SKYDOCKED_1_2_0);
    assert_eq!(fs::read(skydocked.program.with_added_extension("previous")).unwrap(), INSTALLED);
    assert!(!path.exists());
}

#[tokio::test]
async fn refused_refresh_preserves_the_pending_download_and_tampering_blocks_activation() {
    let skydocked = Skydocked::new("1.1.0", Some(PUBLIC_KEY), manifest("1.2.0", SIGNATURE), SKYDOCKED_1_2_0).await;
    let path = skydocked.program.with_extension("pending");
    let offer = updater::stage(&skydocked.updater, &path, "1.2.0", |_| {}).await.unwrap();
    for (version, payload) in [("1.2.0", &SKYDOCKED_1_2_0[..15]), ("1.3.0", SKYDOCKED_1_2_0)] {
        let bad = Skydocked::new("1.1.0", Some(PUBLIC_KEY), manifest(version, SIGNATURE), payload).await;
        assert_eq!(updater::stage(&bad.updater, &path, version, |_| {}).await.unwrap_err().kind, Trouble::Signature);
    }
    assert_eq!(updater::cached(&skydocked.updater, &path).unwrap(), Some(offer));
    let mut bytes = fs::read(&path).unwrap();
    *bytes.last_mut().unwrap() ^= 1;
    fs::write(&path, &bytes).unwrap();
    assert_eq!(
        updater::activate(&skydocked.updater, &path, &skydocked.program, "1.2.0", async |_| panic!()).await.unwrap_err().kind,
        Trouble::Signature
    );
    assert_eq!(skydocked.program(), INSTALLED);
    assert_eq!(updater::cached(&skydocked.updater, &path).unwrap_err().kind, Trouble::Signature);
    assert!(!path.exists());
}

#[tokio::test]
async fn an_already_installed_preview_is_discarded() {
    let skydocked = Skydocked::new("1.1.0", Some(PUBLIC_KEY), manifest("1.2.0", SIGNATURE), SKYDOCKED_1_2_0).await;
    let path = skydocked.program.with_extension("pending");
    updater::stage(&skydocked.updater, &path, "1.2.0", |_| {}).await.unwrap();
    let current = Skydocked::new("1.2.0", Some(PUBLIC_KEY), manifest("1.2.0", SIGNATURE), SKYDOCKED_1_2_0).await;
    assert!(updater::cached(&current.updater, &path).unwrap().is_none());
    assert!(!path.exists());
}

/// Sends the package in ten pieces with `gap` between them, like a slow connection.
async fn slow_download(
    limit: impl FnOnce(tauri_plugin_updater::UpdaterBuilder) -> tauri_plugin_updater::UpdaterBuilder,
    gap: Duration,
) -> (u64, Result<Offer, updater::Problem>) {
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", server.local_addr().unwrap());
    let mut release = manifest("1.2.0", SIGNATURE);
    release["platforms"][TARGET]["url"] = json!(format!("{url}/package"));
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = server.accept().await {
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                request.push(stream.read_u8().await.unwrap());
            }
            let manifest = release.to_string();
            let (body, pieces) = if request.starts_with(b"GET /package ") { (SKYDOCKED_1_2_0, 10) } else { (manifest.as_bytes(), 1) };
            stream
                .write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).as_bytes())
                .await
                .unwrap();
            for (index, piece) in body.chunks(body.len().div_ceil(pieces)).enumerate() {
                if index > 0 {
                    tokio::time::sleep(gap).await;
                }
                if stream.write_all(piece).await.is_err() {
                    break;
                }
            }
        }
    });
    let app = app("1.1.0", shipped_config());
    let endpoint = format!("{url}/latest.json").parse().unwrap();
    let updater =
        limit(app.updater_builder().target(TARGET).pubkey(PUBLIC_KEY).no_proxy()).endpoints(vec![endpoint]).unwrap().build().unwrap();
    let home = tempfile::tempdir().unwrap();
    let mut done = 0;
    let staged = updater::stage(&updater, &home.path().join("pending"), "1.2.0", |progress| done = progress.done).await;
    (done, staged)
}

#[tokio::test]
async fn a_slow_download_finishes_and_a_stalled_one_ends() {
    let limit = Duration::from_millis(500);
    let patient = |builder| updater::give_up_when_stalled(builder, limit);
    assert_eq!(slow_download(patient, Duration::from_millis(100)).await.1.unwrap().version, "1.2.0");
    let (done, stalled) = slow_download(patient, Duration::from_secs(2)).await;
    assert_eq!(stalled.unwrap_err().kind, Trouble::Offline);
    assert!(done > 0, "it must stall in the middle of the package");
}
