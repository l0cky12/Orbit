import { useRef, useState } from "react";
import { useStore } from "../../lib/store";
import { shell, troubleOf } from "../../native/bridge";
import { profileOf } from "../../native/home";
import { core, home, mode, saveNow } from "../../ui/session";
import { ask, Field, textIn } from "./form";
import { Row, Section } from "./setting-rows";

const labels = {
  loading: "Checking Orbit Home…",
  pending: "Saving bot changes…",
  saved: "Bots saved to Orbit Home",
  offline: "Orbit Home is offline",
  conflict: "Bots changed on another device",
};

type Sync = NonNullable<typeof home>;

export function HomeNotice({ sync, open }: { sync: Sync; open: () => void }) {
  const { state } = useStore(sync.status, (s) => s);
  if (state !== "offline" && state !== "conflict") return null;
  return (
    <div className="home-notice" role="alert">
      <button onClick={open}>{labels[state]}. {sync.draftRevision() !== undefined && "Bot edits are on this device only. "}Open settings</button>
    </div>
  );
}

function BotStatus({ sync }: { sync: Sync }) {
  const { state, error } = useStore(sync.status, (s) => s);
  const conflict = state === "conflict";
  const reload = () => ask({
    title: "Reload saved bots?",
    text: "This discards bot edits on this device and loads the version in Orbit Home. Message drafts stay on this device.",
    confirm: "Reload saved bots",
    danger: true,
    onSubmit: () => void sync.refresh(true),
  });
  return (
    <Row label={<span role="status">{labels[state]}</span>} note={
      <>
        {!conflict && error}
        {sync.draftRevision() !== undefined && state !== "pending" && " Your bot edits are on this device only."}
      </>
    }>
      {(conflict || (state === "offline" && sync.draftRevision() !== undefined)) && (
        <button className="pill" onClick={reload}>Reload saved bots</button>
      )}
      {!conflict && (
        <button className="pill" disabled={state === "pending" || state === "loading"} onClick={() => void sync.retry()}>
          {state === "offline" ? "Try again" : "Refresh"}
        </button>
      )}
    </Row>
  );
}

export function HomeSettings() {
  const password = useRef<HTMLInputElement>(null);
  const [move, setMove] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [restartError, setRestartError] = useState("");

  async function restart() {
    setRestartError("");
    setBusy("Restarting Orbit…");
    try {
      await shell.homeRestart();
    } catch (reason) {
      setRestartError(troubleOf(reason));
    }
  }

  async function change(form?: FormData) {
    if (busy) return;
    setBusy(form ? move ? "Moving to Orbit Home. This can take a few minutes." : "Signing in…" : "Signing out…");
    setError("");
    try {
      if ((!home || home.loaded()) && !(await saveNow())) throw new Error("Orbit could not save changes on this device. Try again.");
      if (form) {
        await shell.homeLogin({
          server: textIn(form, "server").trim(), email: textIn(form, "email").trim(), password: textIn(form, "password"),
          move, bots: move ? core.snapshot().bots.map(profileOf) : [],
        });
      } else await shell.homeLogout();
      await restart();
    } catch (reason) {
      const hint = move ? " To retry, sign in to the same account with the move option selected." : "";
      setError(troubleOf(reason) + hint);
      setBusy("");
    }
  }

  return (
    <div className="home-settings">
      {mode.kind === "home" && home ? (
        <>
          <Section title="Private home">
            <Row label={mode.account.email} note={mode.server}>
              <button className="pill" onClick={() => ask({
                title: "Sign out on this device?",
                text: "Orbit will restart in local mode. Your bots stay in Orbit Home. If you moved this installation, Orbit keeps the old backup inactive and starts a new local workspace.",
                confirm: "Sign out and restart",
                onSubmit: () => void change(),
              })}>Sign out</button>
            </Row>
            <BotStatus sync={home} />
          </Section>
          <p>Use this server and email on your other device. Conversations and routines run in Orbit Home. Message drafts stay on each device.</p>
        </>
      ) : (
        <>
          <p>Sign in to your private server to use the same bots and chats on another device. Set up a model provider on the server first.</p>
          <form onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            if (password.current) password.current.value = "";
            void change(form);
          }}>
            <Field required label="Server address" name="server" type="url" placeholder="https://home.example.com" />
            <Field required label="Email" name="email" type="email" autoComplete="username" />
            <Field ref={password} required label="Password" name="password" type="password" autoComplete="off" />
            <Section>
              <label className="home-move">
                <input type="checkbox" name="move" checked={move} onChange={(event) => setMove(event.target.checked)} />
                Move this installation to an empty Orbit Home
              </label>
              <p>{move
                ? "Finish active chats first. Orbit sends bots, chats, memories, rooms, routine schedules, run history and completed task records to this server. The local copy stays offline as a backup. Files, drafts, permissions and provider secrets stay here."
                : "Leave this off to join an existing home. Your local bots and chats stay separate."}</p>
            </Section>
            <button className="pill is-solid" type="submit" disabled={!!busy}>{move ? "Sign in, move and restart" : "Sign in and restart"}</button>
          </form>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {busy && (
        <dialog className="dialog dialog-small home-progress" ref={(node) => { if (node && !node.open) node.showModal(); }}
          aria-label="Orbit Home" onCancel={(event) => event.preventDefault()}>
          <p role="status">{restartError || busy}</p>
          {restartError && <button className="pill" onClick={() => void restart()}>Restart Orbit</button>}
        </dialog>
      )}
    </div>
  );
}
