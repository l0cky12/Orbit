use std::{
    io,
    ops::Deref,
    path::PathBuf,
    sync::{Arc, Mutex, RwLock},
};

use tauri::{
    Manager, Runtime, async_runtime,
    ipc::{CommandArg, CommandItem, InvokeError},
};
use tokio::sync::watch;

use crate::{
    agentd::{Launch, Link},
    home::Connection,
    journal,
    sign_in::SignIns,
    subscriptions::Follows,
    voice::{Voice, downloads::Catalog},
};

/// A page sends the number of its account with each command. It has that number from its address.
const HEADER: &str = "x-skydocked-account";
const LEFT: &str = "Skydocked changed accounts. Try again in the new window.";

/// The open account and the work that belongs to it. A switch replaces all of it, so work that already runs keeps its own account.
pub(crate) struct Opened {
    number: u64,
    connection: Arc<Connection>,
    pub voice: Voice,
    pub follows: Follows,
    pub sign_ins: SignIns,
    quit: watch::Sender<bool>,
    supervisor: Mutex<Option<async_runtime::JoinHandle<()>>>,
    helpers: Vec<async_runtime::JoinHandle<()>>,
}

impl Deref for Opened {
    type Target = Connection;

    fn deref(&self) -> &Connection {
        &self.connection
    }
}

impl Opened {
    fn start(number: u64, connection: Connection, launch: Option<Launch>, shown: watch::Sender<Link>) -> Self {
        let connection = Arc::new(connection);
        let client = connection.client.clone();
        let (quit, quitting) = watch::channel(false);
        let supervisor = async_runtime::spawn(connection.clone().supervise(launch, quitting));
        let mut link = client.link();
        let mut helpers = vec![async_runtime::spawn(async move {
            loop {
                let now = link.borrow_and_update().clone();
                shown.send_if_modified(|before| {
                    let changed = *before != now;
                    *before = now;
                    changed
                });
                if link.changed().await.is_err() {
                    return;
                }
            }
        })];
        if connection.local_daemon.is_some() {
            let cleaning = client.clone();
            helpers.push(async_runtime::spawn(async move { cleaning.clean_up().await }));
        }
        Self {
            number,
            voice: Voice::new(connection.data.join("voice-models"), Catalog::of_the_page(), crate::search_path(), client),
            sign_ins: SignIns::new(connection.local_daemon.is_none()),
            connection,
            follows: Follows::default(),
            quit,
            supervisor: Mutex::new(Some(supervisor)),
            helpers,
        }
    }

    async fn finish(&self) {
        self.voice.stop();
        #[cfg(unix)]
        self.voice.end_recording();
        self.voice.downloads.cancel();
        self.follows.stop_all();
        self.sign_ins.stop_all().await;
        for helper in &self.helpers {
            helper.abort();
        }
        self.quit.send_replace(true);
        let supervisor = self.supervisor.lock().unwrap().take();
        if let Some(supervisor) = supervisor {
            let _ = supervisor.await;
        }
    }
}

pub(crate) struct Accounts {
    root: PathBuf,
    local: PathBuf,
    pub launch: Option<Launch>,
    link: watch::Sender<Link>,
    current: RwLock<Arc<Opened>>,
    switching: tokio::sync::Mutex<()>,
}

impl Accounts {
    pub fn open(root: PathBuf, local: PathBuf, launch: Option<Launch>) -> io::Result<Self> {
        let connection = Connection::open(root.clone(), local.clone())?;
        let (link, _) = watch::channel(Link::Connecting);
        let opened = Opened::start(0, connection, launch.clone(), link.clone());
        Ok(Self { root, local, launch, link, current: RwLock::new(Arc::new(opened)), switching: tokio::sync::Mutex::default() })
    }

    pub fn current(&self) -> Arc<Opened> {
        self.current.read().unwrap().clone()
    }

    pub fn number(&self) -> String {
        self.current().number.to_string()
    }

    /// The link of the open account, whichever that is.
    pub fn link(&self) -> watch::Receiver<Link> {
        self.link.subscribe()
    }

    /// Opens the account that the last sign-in or sign-out saved. The old account stays open when that fails.
    pub async fn switch(&self) -> io::Result<u64> {
        let _one_at_a_time = self.switching.lock().await;
        let next = Connection::open(self.root.clone(), self.local.clone())?;
        let old = self.current();
        // The old agentd has to be gone before another one starts.
        old.finish().await;
        self.link.send_replace(Link::Connecting);
        journal::follow(next.logs());
        let opened = Opened::start(old.number + 1, next, self.launch.clone(), self.link.clone());
        let number = opened.number;
        *self.current.write().unwrap() = Arc::new(opened);
        Ok(number)
    }

    pub async fn finish(&self) {
        let _after_a_switch = self.switching.lock().await;
        self.current().finish().await;
    }
}

/// The account that a command works for. A page of an earlier account gets an error, so it can never read or change the open one.
pub(crate) struct Current(Arc<Opened>);

impl Deref for Current {
    type Target = Opened;

    fn deref(&self) -> &Opened {
        &self.0
    }
}

impl<'de, R: Runtime> CommandArg<'de, R> for Current {
    fn from_command(command: CommandItem<'de, R>) -> Result<Self, InvokeError> {
        let opened = command.message.webview_ref().state::<Accounts>().current();
        let sent = command.message.headers().get(HEADER).and_then(|value| value.to_str().ok()?.parse().ok());
        // A page that names no account comes from the start, before any switch.
        if sent.unwrap_or(0) == opened.number { Ok(Self(opened)) } else { Err(InvokeError::from(LEFT)) }
    }
}
