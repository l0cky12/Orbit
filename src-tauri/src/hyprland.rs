use std::{
    env, io,
    path::{Path, PathBuf},
    time::Duration,
};

use serde::Serialize;
use serde_json::Value;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::UnixStream,
    time::timeout,
};

use crate::desktop::Layout;

const ANSWER_WITHIN: Duration = Duration::from_secs(1);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Syntax {
    Lua,
    Hyprlang,
}

#[derive(Clone, Debug)]
pub struct Hyprland {
    socket: PathBuf,
    syntax: Syntax,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    version: Option<String>,
    scales: Vec<f64>,
    shortcut: Option<String>,
    example: String,
}

impl Hyprland {
    pub fn detect() -> Option<Self> {
        let signature = env::var_os("HYPRLAND_INSTANCE_SIGNATURE")?;
        let runtime = env::var_os("XDG_RUNTIME_DIR")?;
        let config = env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).or_else(|| Some(env::home_dir()?.join(".config")))?;
        Self::at(&Path::new(&runtime).join("hypr").join(signature), &config.join("hypr"))
    }

    fn at(instance: &Path, config: &Path) -> Option<Self> {
        let socket = instance.join(".socket.sock");
        let syntax = if config.join("hyprland.lua").exists() { Syntax::Lua } else { Syntax::Hyprlang };
        socket.exists().then_some(Self { socket, syntax })
    }

    async fn ask(&self, question: &str) -> io::Result<Value> {
        let exchange = async {
            let mut socket = UnixStream::connect(&self.socket).await?;
            socket.write_all(format!("j/{question}").as_bytes()).await?;
            let mut answer = Vec::new();
            socket.read_to_end(&mut answer).await?;
            Ok(serde_json::from_slice(&answer)?)
        };
        timeout(ANSWER_WITHIN, exchange).await?
    }

    pub async fn focused_output(&self) -> Option<String> {
        let monitors = self.ask("monitors").await.ok()?;
        let focused = monitors.as_array()?.iter().find(|monitor| monitor["focused"] == true)?;
        focused["name"].as_str().map(str::to_owned)
    }

    pub async fn report(&self, layout: Layout) -> Report {
        let (version, monitors, shortcuts) = tokio::join!(self.ask("version"), self.ask("monitors"), self.ask("globalshortcuts"));
        let list = |answer: io::Result<Value>| answer.ok().and_then(|value| value.as_array().cloned()).unwrap_or_default();
        let shortcut = list(shortcuts)
            .iter()
            .filter_map(|shortcut| shortcut["name"].as_str())
            .find(|name| name.ends_with(":quick-chat"))
            .map(str::to_owned);
        Report {
            version: version.ok().and_then(|version| version["tag"].as_str().map(str::to_owned)),
            scales: list(monitors).iter().filter_map(|monitor| monitor["scale"].as_f64()).collect(),
            example: example(self.syntax, layout, shortcut.as_deref()),
            shortcut,
        }
    }
}

fn example(syntax: Syntax, layout: Layout, shortcut: Option<&str>) -> String {
    match syntax {
        Syntax::Hyprlang => match shortcut {
            Some(name) => format!("bind = SUPER, SPACE, global, {name}"),
            None => "bind = SUPER, SPACE, exec, skydocked --quick-chat".to_owned(),
        },
        Syntax::Lua => {
            let action = match shortcut {
                Some(name) => format!("hl.dsp.global(\"{name}\")"),
                None => "hl.dsp.exec_cmd(\"skydocked --quick-chat\")".to_owned(),
            };
            let place = match layout {
                Layout::Palette => "center = true",
                Layout::Panel => "move = { \"monitor_w-window_w-16\", \"(monitor_h-window_h)*0.5\" }",
                Layout::Card => "move = { \"monitor_w-window_w-16\", \"monitor_h-window_h-16\" }",
                Layout::Strip => "move = { \"(monitor_w-window_w)*0.5\", \"monitor_h-window_h-16\" }",
            };
            format!(
                "hl.bind(\"SUPER + SPACE\", {action})\n\
                 hl.window_rule({{\n  name = \"skydocked-quick-chat\",\n  match = {{ title = \"^(Skydocked Quick Chat)$\" }},\n  float = true,\n  pin = true,\n  {place},\n}})"
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use tokio::net::UnixListener;

    use super::*;

    fn pretend(folder: &Path, shortcuts: &'static str) -> Arc<Mutex<Vec<String>>> {
        let listener = UnixListener::bind(folder.join(".socket.sock")).unwrap();
        let asked = Arc::new(Mutex::new(Vec::new()));
        let seen = asked.clone();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut request = [0; 256];
                let size = socket.read(&mut request).await.unwrap();
                let request = String::from_utf8_lossy(&request[..size]).into_owned();
                let answer = match request.as_str() {
                    "j/version" => "{\"tag\":\"v0.52.1\"}",
                    "j/monitors" => "[{\"name\":\"eDP-1\",\"scale\":1.25},{\"name\":\"DP-1\",\"scale\":1.0,\"focused\":true}]",
                    _ => shortcuts,
                };
                seen.lock().unwrap().push(request);
                socket.write_all(answer.as_bytes()).await.unwrap();
            }
        });
        asked
    }

    #[tokio::test]
    async fn reports_the_session_with_questions_only() {
        let home = tempfile::tempdir().unwrap();
        let asked = pretend(home.path(), "[{\"name\":\"other:thing\"},{\"name\":\"io.example:quick-chat\"}]");
        let hyprland = Hyprland::at(home.path(), &home.path().join("none")).unwrap();

        let report = hyprland.report(Layout::Palette).await;
        assert_eq!(report.version.as_deref(), Some("v0.52.1"));
        assert_eq!(report.scales, [1.25, 1.0]);
        assert_eq!(report.example, "bind = SUPER, SPACE, global, io.example:quick-chat");

        let mut asked = asked.lock().unwrap().clone();
        asked.sort();
        assert_eq!(asked, ["j/globalshortcuts", "j/monitors", "j/version"]);
    }

    #[tokio::test]
    async fn names_the_output_in_use() {
        let home = tempfile::tempdir().unwrap();
        pretend(home.path(), "[]");
        let hyprland = Hyprland::at(home.path(), home.path()).unwrap();
        assert_eq!(hyprland.focused_output().await.as_deref(), Some("DP-1"));
    }

    #[tokio::test]
    async fn an_example_matches_a_lua_configuration_and_leaves_it_alone() {
        let home = tempfile::tempdir().unwrap();
        pretend(home.path(), "[]");
        let config = home.path().join("hyprland.lua");
        std::fs::write(&config, "-- mine").unwrap();

        let report = Hyprland::at(home.path(), home.path()).unwrap().report(Layout::Card).await;
        assert_eq!(report.shortcut, None);
        assert!(report.example.starts_with("hl.bind(\"SUPER + SPACE\", hl.dsp.exec_cmd(\"skydocked --quick-chat\"))"));
        assert_eq!(std::fs::read_to_string(config).unwrap(), "-- mine");
    }

    #[tokio::test]
    async fn is_absent_without_a_session_and_quiet_after_it_ends() {
        let home = tempfile::tempdir().unwrap();
        assert!(Hyprland::at(home.path(), home.path()).is_none());

        drop(UnixListener::bind(home.path().join(".socket.sock")).unwrap());
        let report = Hyprland::at(home.path(), home.path()).unwrap().report(Layout::Palette).await;
        assert_eq!((report.version, report.scales, report.shortcut), (None, vec![], None));
    }
}
