import { HistoryTransfer } from "./history-transfer";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useStore } from "../../lib/store";
import { shell, troubleOf, type MoveFollowUp } from "../../native/bridge";
import { domainOf, draftsOnDevice, managedCloud, profileOf, syncWords } from "../../native/home";
import { core, home, mode, preferences, saveNow, useView, useWorld } from "../../ui/session";
import { lock } from "../vault/home";
import { Icon } from "../Icon";
import { ask, Field, textIn } from "./form";
import { Row, Section } from "./setting-rows";

type Sync = NonNullable<typeof home>;

/** True once `active` has lasted `ms`, so a save that finishes at once never flashes a banner. */
function useAfter(ms: number, active: boolean) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!active) return setLate(false);
    const timer = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(timer);
  }, [active, ms]);
  return active && late;
}

export function HomeNotice({ sync, open }: { sync: Sync; open: () => void }) {
  const status = useStore(sync.status, (s) => s);
  const { state, unsaved } = status;
  const slow = useAfter(1500, state === "pending");
  if (state === "pending") {
    return slow ? <div className="home-notice" role="status">Saving bot changes…</div> : null;
  }
  if (state !== "offline" && state !== "unsent" && state !== "conflict") return null;
  const { label } = syncWords(status);
  return (
    <div className="home-notice" role="alert">
      <button onClick={open}>
        {label}. {unsaved && state === "conflict" && "Your changes are on this device only. "}Open settings
      </button>
      {state !== "conflict" && (
        <button onClick={() => void sync.retry()}>{state === "unsent" ? "Save now" : "Try again"}</button>
      )}
    </div>
  );
}

function BotStatus({ sync }: { sync: Sync }) {
  const status = useStore(sync.status, (s) => s);
  const { state, unsaved } = status;
  const { label, note } = syncWords(status);
  const reload = () => ask({
    title: "Reload saved bots?",
    text: "This discards bot changes on this device and loads the version in Skydocked Home. Message drafts stay on this device.",
    confirm: "Reload saved bots",
    danger: true,
    onSubmit: () => void sync.refresh(true),
  });
  const waiting = state === "pending" || state === "loading";
  return (
    <Row label={<span role="status">{label}</span>} note={note}>
      {unsaved && state !== "pending" && <button className="pill" onClick={reload}>Reload saved bots</button>}
      {state !== "conflict" && (
        <button className="pill" disabled={waiting} onClick={() => void sync.retry()}>
          {state === "unsent" ? "Save now" : state === "offline" ? "Try again" : "Refresh"}
        </button>
      )}
    </Row>
  );
}

function Drafts() {
  const drafts = useView((v) => v.drafts);
  const bots = useWorld((world) => world.bots);
  const count = draftsOnDevice(drafts, home?.loaded() ? bots : undefined);
  return (
    <Row
      label={<span role="status">{count === 0 ? "No message drafts" : count === 1 ? "1 message draft" : `${count} message drafts`}</span>}
      note={count === 0
        ? "A message you start writing is kept on this device until you send it."
        : "Kept on this device only. Skydocked Home does not receive a draft until you send it."}
    />
  );
}

/** Skydocked Home runs on a box that belongs to a Skydocked Cloud plan, so that plan is the one thing to explain before signing in. */
const PLAN = "Skydocked Home is a shared workspace powered by Skydocked Cloud. It needs a Skydocked Cloud plan and runs on one box from that plan.";

function Connected({ sync, signOut }: { sync: Sync; signOut: () => void }) {
  if (mode.kind !== "home") return null;
  const confirm = () => ask({
    title: "Sign out on this device?",
    text: "Skydocked will open your local bots. Your Home bots stay in Skydocked Home."
      + (sync.status.get().unsaved ? " Bot changes that have not saved to Skydocked Home will not appear in local mode." : "")
      + " Message drafts and unsaved bot changes stay on this device for this account, and come back when you sign in to it again."
      + " If you moved this installation, Skydocked keeps the old backup inactive and starts a new local workspace.",
    confirm: "Sign out",
    onSubmit: signOut,
  });
  return (
    <>
      <Section title="Skydocked Home">
        <Row lead={<Icon name="skydocked" size={24} />} label={mode.account.email} note={`Skydocked Cloud, ${domainOf(mode.server)}`}>
          <button className="pill" onClick={confirm}>Sign out</button>
        </Row>
      </Section>
      <Section title="On this device">
        <BotStatus sync={sync} />
        <Drafts />
      </Section>
      <p>{PLAN} Conversations and routines run there. Sign in with the same email on your other devices to see the same bots and chats.</p>
      <p>Plan and billing cannot be changed while you are signed in to Skydocked Home. Sign out of Skydocked Home to manage them in local mode.</p>
    </>
  );
}

/** Shown under the Skydocked Cloud plan and boxes of a local Skydocked, so the plan leads to the shared workspace. */
const syncLabels = {
  disconnected: "Disconnected", syncing: "Synchronizing…", current: "Up to date",
  offline: "Offline. You can keep working on this device.", pending: "Changes waiting to sync",
  conflict: "Review changes from another device", expired: "Sign-in expired. Disconnect and sign in again.",
  unsupported: "Update the Home server to sync settings.", deleted: "Synced settings were removed from Home.",
  restored: "Home has an earlier or different copy. Review before syncing.",
  confirm: "Check these settings before syncing to this account.", storage: "Check saved settings on this device and try again.",
};

const scope = "Sync theme, accent, density, spell check and line wrapping. Chats stay here unless you transfer a copy. Providers, credentials and commands stay here.";

export function SharedWorkspaceLink({ open }: { open: () => void }) {
  const { account, phase } = useStore(preferences.status, (s) => s);
  return (
    <div className="home-settings home-link">
      <Section title="Skydocked Home">
        <Row label={account ? syncLabels[phase] : "Sync settings"} note={account?.email ?? scope}>
          <button className="pill" data-action="open-home" onClick={open}>{account ? "Manage sync" : "Sign in to Skydocked Home"}</button>
        </Row>
      </Section>
    </div>
  );
}

function MoveQueueReview({ initial, close }: { initial: MoveFollowUp[]; close: () => void }) {
  const [messages, setMessages] = useState(initial);
  const [selected, setSelected] = useState<string>();
  const [loading, setLoading] = useState(false);
  const working = useRef(false);
  const [error, setError] = useState("");

  async function update(request: () => Promise<{ messages: MoveFollowUp[] }>) {
    if (working.current) return;
    working.current = true;
    setLoading(true);
    setSelected(undefined);
    setError("");
    try {
      setMessages((await request()).messages);
    } catch (reason) {
      setMessages([]);
      setError(troubleOf(reason));
    } finally {
      working.current = false;
      setLoading(false);
    }
  }

  return (
    <Section title="Queued messages on this device">
      <div className="home-move-review">
        <p>Queued messages must be sent or canceled before moving. This list includes messages from chats that are no longer in your sidebar.</p>
        {error && <p role="alert">{error}</p>}
        {loading && <p role="status">Checking queued messages…</p>}
        {!loading && !error && messages.length === 0 && <p role="status">No queued messages on this device.</p>}
        <ul>
          {messages.map((message) => (
            <li key={message.revision}>
              <p className="home-queued-text">{message.text}</p>
              <p><small>Chat {message.sessionId} · Message {message.id}</small></p>
              {selected === message.revision ? (
                <>
                  <p>Cancel this queued message? It will be removed from the queue.</p>
                  <button className="pill" type="button" onClick={() => setSelected(undefined)}>Keep message</button>
                  <button className="pill" type="button" disabled={loading}
                    onClick={() => void update(() => shell.cancelMoveFollowUp(message))}>Confirm cancellation</button>
                </>
              ) : (
                <button className="pill" type="button" disabled={loading || selected !== undefined}
                  onClick={() => setSelected(message.revision)}>Cancel queued message</button>
              )}
            </li>
          ))}
        </ul>
        <button className="pill" type="button" disabled={loading} onClick={() => void update(shell.homeMoveFollowUps)}>Refresh list</button>
        <button className="pill" type="button" disabled={loading} onClick={close}>Back to move</button>
      </div>
    </Section>
  );
}

function SyncSettings({ disconnect }: { disconnect: () => void }) {
  const { account, phase, comparison } = useStore(preferences.status, (s) => s);
  const remote = comparison?.remote.appearance;
  const labels = { theme: "Theme", accent: "Accent", density: "Density", spelling: "Spell check", wordWrap: "Line wrapping" };
  const display = (value: string | boolean) => typeof value === "boolean" ? value ? "On" : "Off" : value;
  if (!account) return null;
  return (
    <>
      <Section title="Sync settings">
        <Row label={<span role="status">{syncLabels[phase]}</span>} note={scope}>
          <button className="pill" disabled={phase === "syncing"} onClick={() => void preferences.refresh()}>Sync now</button>
        </Row>
        {comparison && (
          <>
            {(["theme", "accent", "density", "spelling", "wordWrap"] as const).map((key) =>
              comparison.local[key] !== remote?.[key] && (
                <Row key={key} label={labels[key]} note={remote
                  ? `This device · ${display(comparison.local[key])}    Home · ${display(remote[key])}`
                  : `This device · ${display(comparison.local[key])}`} />
              ))}
            <Row label={remote ? "Which version should win when both changed?" : "Upload settings from this device?"}
              note={remote ? "Changes to different settings are combined automatically." : "Sync waits for your choice. You can also disconnect."}>
              {remote && <button className="pill" onClick={() => void preferences.resolve("remote")}>Use Home</button>}
              <button className="pill" data-action="use-local" onClick={() => void preferences.resolve("local")}>{remote ? "Use this device" : "Upload settings"}</button>
            </Row>
          </>
        )}
      </Section>
      <Section title="Connected account">
        <Row label={account.email} note={domainOf(account.server)}>
          <button className="pill" data-action="disconnect-sync" onClick={disconnect}>Disconnect</button>
        </Row>
      </Section>
      <p>Disconnecting stops sync and keeps your settings on this device.</p>
      {account.deviceId && <p>Sync device ID · <code>{account.deviceId}</code></p>}
      <HistoryTransfer key={account.session} account={account} />
    </>
  );
}

export function HomeSettings() {
  const { account, phase } = useStore(preferences.status, (s) => s);
  const [remote, setRemote] = useState(false);
  const password = useRef<HTMLInputElement>(null);
  const [move, setMove] = useState(false);
  const [review, setReview] = useState<MoveFollowUp[] | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [switchError, setSwitchError] = useState("");
  const cloud = managedCloud(mode);

  async function reviewQueues() {
    setBusy("Checking queued messages…");
    setError("");
    try {
      setReview((await shell.homeMoveFollowUps()).messages);
    } catch (reason) {
      setError(troubleOf(reason));
    } finally {
      setBusy("");
    }
  }

  async function open() {
    setSwitchError("");
    setBusy("Opening your bots…");
    try {
      await shell.homeSwitch();
    } catch (reason) {
      setSwitchError(troubleOf(reason));
    }
  }

  async function change(form?: FormData) {
    if (busy) return;
    setBusy(form ? move ? "Moving to Skydocked Home. This can take a few minutes." : "Signing in…" : "Signing out…");
    setError("");
    try {
      if (form && move) {
        const { messages } = await shell.homeMoveFollowUps();
        if (messages.length) {
          setReview(messages);
          setBusy("");
          return;
        }
      }
      if ((!home || home.loaded()) && !(await saveNow())) throw new Error("Skydocked could not save changes on this device. Try again.");
      if (form) {
        await shell.homeLogin({
          server: cloud?.address ?? textIn(form, "server").trim(), email: textIn(form, "email").trim(), password: textIn(form, "password"),
          ...(remote && { remote: true }), move, bots: move ? core.snapshot().bots.map(profileOf) : [],
        });
        if (!move && !remote) {
          void preferences.connect();
          setBusy("");
          return;
        }
      } else {
        // Signing out must still work offline. The server expires an unreachable grant.
        await lock().catch(() => {});
        await shell.homeLogout();
      }
      await open();
    } catch (reason) {
      setError(troubleOf(reason));
      setBusy("");
    }
  }

  return (
    <div className="home-settings">
      {mode.kind === "home" && home ? <Connected sync={home} signOut={() => void change()} /> : account ? (
        <SyncSettings disconnect={() => {
          setBusy("Disconnecting…");
          void preferences.disconnect().catch((reason) => setError(troubleOf(reason))).finally(() => setBusy(""));
        }} />
      ) : (
        <>
          <p>{remote || move ? PLAN : scope}</p>
          {phase === "storage" && (
            <Section title="Cannot read sync sign-in">
              <p role="alert">Keep the unreadable file as a backup and sign in again. Revoke the old device on Home if possible.</p>
              <button className="pill" onClick={() => {
                setError("");
                void shell.repairSync().then(preferences.connect).catch((reason) => setError(troubleOf(reason)));
              }}>Set aside damaged sign-in</button>
            </Section>
          )}
          <form onSubmit={(event) => {
            event.preventDefault();
            if (review) return;
            const form = new FormData(event.currentTarget);
            if (password.current) password.current.value = "";
            void change(form);
          }}>
            {cloud ? (
              <Section>
                <Row label="Skydocked Cloud" note={`You will sign in to ${cloud.domain}. Use your Skydocked Cloud email and password.`} />
              </Section>
            ) : (
              <Field required label="Skydocked Cloud service address" name="server" type="url" placeholder="https://" />
            )}
            <Field required label="Email" name="email" type="email" autoComplete="username" />
            <Field ref={password} required label="Password" name="password" type="password" autoComplete="off" />
            <Section>
              <label className="home-move">
                <input type="checkbox" name="remote" checked={remote} onChange={(event) => {
                  setRemote(event.target.checked);
                  setMove(false);
                  setReview(null);
                }} />
                Open an existing remote workspace instead
              </label>
              {remote && <p>Switches to remote bots and chats. Local services pause until you sign out.</p>}
              <label className="home-move">
                <input type="checkbox" name="move" checked={move} onChange={(event) => { setMove(event.target.checked); setRemote(false); setReview(null); }} />
                Move this installation to an empty Skydocked Home
              </label>
              <p>{move
                ? "Finish active chats first. Skydocked sends bots, chats, memories, rooms, routines, run history and tasks to Skydocked Home. Event routines arrive paused because their connections stay on this computer. The local copy stays offline as a backup. Files, drafts, permissions and provider secrets stay here."
                : "Leave both options off to keep working locally and sync settings."}</p>
              {move && !review && <button className="pill home-review-button" type="button" disabled={!!busy}
                onClick={() => void reviewQueues()}>Review queued messages</button>}
            </Section>
            {move && review && <MoveQueueReview initial={review} close={() => setReview(null)} />}
            <button className="pill is-solid" type="submit" disabled={!!busy || !!review}>{move ? "Sign in and move" : "Sign in"}</button>
          </form>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {busy && (
        <dialog className="dialog dialog-small home-progress" ref={(node) => { if (node && !node.open) node.showModal(); }}
          aria-label="Skydocked Home" onCancel={(event) => event.preventDefault()}>
          <p role="status">{switchError || busy}</p>
          {switchError && <button className="pill" onClick={() => void open()}>Try again</button>}
        </dialog>
      )}
    </div>
  );
}

/** The Skydocked Home sign-in of a local Skydocked, opened from Account. */
export function HomePage({ back }: { back: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  const leave = () => {
    const page = heading.current?.closest(".settings-page");
    flushSync(back);
    page?.querySelector<HTMLElement>('[data-action="open-home"]')?.focus();
  };
  return (
    <>
      <button className="settings-back" onClick={leave}><Icon name="chevronRight" size={15} />Account</button>
      <h2 tabIndex={-1} ref={heading}>Skydocked Home</h2>
      <HomeSettings />
    </>
  );
}
