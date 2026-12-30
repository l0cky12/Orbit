import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { LiveMeeting, Meetings, PastMeeting } from "../../core/meetings";
import type { Bot } from "../../core/types";
import { useStore } from "../../lib/store";
import { isNative, shell, troubleOf } from "../../native/bridge";
import { registeredBots } from "../../native/roster";
import { copyText } from "../../ui/actions";
import { openDialog, toast } from "../../ui/overlay-state";
import { changingChat, chatChange } from "../../ui/session";
import { BrowserSetup } from "../browser-setup/BrowserSetup";
import { Field, ask } from "../dialogs/form";
import { Icon } from "../Icon";
import { openReminder } from "../reminders/Editor";
import { enabled as remindersEnabled, refreshReminders } from "../reminders/client";
import { Switch } from "../Switch";
import { localMeetings, trackMeetings } from "./client";
import "./meetings.css";

type Tracker = ReturnType<typeof trackMeetings>;
const Current = createContext<Tracker | null>(null);

/** Not while the Bot is being removed or started over, and not until agentd has its chat. */
function useReady(botId: string) {
  const registered = useStore(registeredBots, ({ ids }) => !isNative || ids.has(botId));
  return !useStore(chatChange, () => changingChat(botId)) && registered;
}

export function MeetingProvider({ botId, children }: { botId: string; children: ReactNode }) {
  // The header and an open dialog share this state, so keep it through a refused Start over.
  const tracker = useMemo(() => localMeetings ? trackMeetings(botId) : null, [botId]);
  return <Current value={tracker}>{children}</Current>;
}

export function useOpenMeetings(bot: Bot) {
  const tracker = useContext(Current);
  const ready = useReady(bot.id);
  return () => {
    if (!tracker) return toast("Google Meet needs a local Bot in Skydocked for Linux.");
    if (!ready) return toast("Skydocked is still connecting to this Bot. Try again in a moment.");
    openDialog({
      className: "dialog-meetings", title: "Google Meet", icon: "calendar",
      body: <MeetingDialog bot={bot} tracker={tracker} />,
    });
  };
}

export function MeetingButton({ bot }: { bot: Bot }) {
  const tracker = useContext(Current);
  const open = useOpenMeetings(bot);
  return useReady(bot.id) && tracker && <HeaderButton tracker={tracker} open={open} />;
}

function HeaderButton({ tracker, open }: { tracker: Tracker; open: () => void }) {
  useEffect(tracker.watch, [tracker]);
  const active = useStore(tracker.state, (state) => !!state.data?.active);
  const recording = useStore(tracker.state, (state) => !!state.data?.active?.recording);
  const label = recording ? "View recording" : active ? "View meeting" : "Add meeting";
  return (
    <button className="pill meet-open" data-active={active} aria-label={label} title={label} onClick={open}>
      <Icon name="calendar" size={16} />
      <span>{recording ? "Recording" : label}</span>
    </button>
  );
}

/** Start over can finish behind an open dialog. */
function MeetingDialog({ bot, tracker }: { bot: Bot; tracker: Tracker }) {
  if (useReady(bot.id)) return <MeetingPanel bot={bot} tracker={tracker} />;
  return <div className="meet-body"><p role="status">Skydocked is getting this Bot ready. This takes a moment.</p></div>;
}

function MeetingPanel({ bot, tracker }: { bot: Bot; tracker: Tracker }) {
  useEffect(tracker.watch, [tracker]);
  const { data, error, busy } = useStore(tracker.state, (value) => value);
  const [past, setPast] = useState<PastMeeting | null>(null);
  const [sendsBot, setSendsBot] = useState(false);
  if (past && data?.history.some((entry) => entry.id === past.id)) {
    return <Notes botId={bot.id} tracker={tracker} past={past} back={() => setPast(null)} />;
  }
  return (
    <div className="meet-body scrolls">
      {error && (
        <div role="alert" className="meet-warning">
          {error} <button onClick={() => void tracker.refresh()} disabled={busy}>Try again</button>
        </div>
      )}
      {!data && !error && <p role="status">Checking meeting settings…</p>}
      {data?.error && <p role="alert" className="meet-warning">{data.error}</p>}
      {data && (data.active
        ? data.active.recording
          ? <LiveRecording meeting={data.active} app={data.active.recording.app} tracker={tracker} busy={busy} />
          : <Live meeting={data.active} tracker={tracker} busy={busy} />
        : isNative && !sendsBot
          ? <Record tracker={tracker} busy={busy} />
          : <Join bot={bot} tracker={tracker} data={data} busy={busy} />)}
      {data && !data.active && isNative && <div className="meet-links">
        <button disabled={busy} onClick={() => setSendsBot(!sendsBot)}>{sendsBot ? "Record on this computer instead" : `Send ${bot.name} to a Google Meet call instead`}</button>
      </div>}
      {data && data.history.length > 0 && (
        <section className="meet-history">
          <h3>Past meetings</h3>
          {data.history.map((entry) => (
            <button className="meet-record" key={entry.id} onClick={() => setPast(entry)} disabled={busy}>
              <span>
                <b>{when(entry.startedAt)}</b>
                <small>{entry.notice || kind(entry)}</small>
              </span>
              <Icon name="chevronRight" size={15} />
            </button>
          ))}
        </section>
      )}
    </div>
  );
}

const when = (time: string) => new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const kind = (entry: PastMeeting) => entry.summary ? "Meeting summary" : entry.hasNotes ? "Caption excerpts" : "No notes";

function Join({ bot, tracker, data, busy }: { bot: Bot; tracker: Tracker; data: Meetings; busy: boolean }) {
  const [link, setLink] = useState("");
  const [consent, setConsent] = useState(false);
  const [replies, setReplies] = useState(false);
  const [useModel, setUseModel] = useState(false);
  const [guest, setGuest] = useState(false);
  // Only a removed profile ends the choice to join as a guest.
  if (guest && !data.hasProfile) setGuest(false);
  const signedIn = data.hasProfile && !guest;
  const name = bot.name.trim().replace(/\s+/g, " ").slice(0, 40);
  const disconnect = () => ask({
    title: "Remove Google profile?",
    text: "Skydocked will delete this Bot’s saved Chrome profile on this computer. You’ll keep the meeting notes.",
    danger: true, confirm: "Remove profile",
    onSubmit: () => void tracker.refresh({ kind: "disconnect" }),
  });
  const remove = data.hasProfile && <button type="button" disabled={busy} onClick={disconnect}>Remove profile</button>;
  if (!data.available) return <>
    <BrowserSetup onReady={() => void tracker.refresh()} />
    {remove && <div className="meet-links">{remove}</div>}
  </>;
  return (
    <form className="meet-form" onSubmit={(event) => {
      event.preventDefault();
      if (!consent || !link.trim() || data.signingIn || busy) return;
      void tracker.refresh({ kind: "join", options: { link: link.trim(), signedIn, consent, replies, useModel } });
    }}>
      <Field label="Google Meet link" name="meeting" placeholder="https://meet.google.com/abc-defg-hij" type="url" autoFocus
        required maxLength={2048} spellCheck={false} value={link} onChange={(event) => setLink(event.target.value)} />
      <div className="meet-account">
        <p>{signedIn
          ? <>Joining with the Google account you saved for {name}. If it is your own account, {name} joins next to you as you, and its chat replies appear under your name.</>
          : <>Joining as a guest, <b>{name} (notes)</b>. Meet often turns away guest note takers. Sign in with your own account to have {name} join as you, or with an account the host has invited.</>}</p>
        {data.signingIn ? <p role="status">Sign in with the Bot’s Google account, then close the Chrome window.</p> : (
          <>
            {data.hasProfile && (
              <label className="meet-choice">
                <input type="checkbox" checked={signedIn} onChange={() => setGuest(signedIn)} />
                Use this Bot’s saved Google profile
              </label>
            )}
            <div className="meet-links">
              {data.canSignIn && <button type="button" disabled={busy} onClick={() => void tracker.refresh({ kind: "signIn" })}>
                {data.hasProfile ? "Open Google sign-in" : "Sign in with Google"}
              </button>}
              {remove}
            </div>
          </>
        )}
      </div>
      <div className="setting-card">
        <div className="setting-row">
          <span><b>Reply in Meet chat</b><small>Anyone in the call can say or type “{name}, …” to ask a question. {signedIn && <>Replies start with “{name} (AI):”. </>}Replies are visible to the group and may stay in Google Chat after the call.</small></span>
          <Switch type="button" label="Reply in Meet chat" on={replies} onToggle={() => setReplies(!replies)} />
        </div>
        <div className="setting-row">
          <span>
            <b>Use the Bot’s model</b>
            <small>{useModel
              ? `Sends captions${replies ? " and questions" : ""} to the Bot’s model provider for a summary${replies ? " and replies" : ""}.`
              : "Skydocked groups captions into notes on this computer. It saves no audio or video."}</small>
          </span>
          <Switch type="button" label="Use the Bot’s model" on={useModel} onToggle={() => setUseModel(!useModel)} />
        </div>
      </div>
      <label className="meet-choice">
        <input type="checkbox" required checked={consent} onChange={() => setConsent(!consent)} />
        I have permission to save captions and notes on this computer.
      </label>
      <button className="pill is-solid" type="submit" disabled={!link.trim() || !consent || busy || data.signingIn}>Join meeting</button>
    </form>
  );
}

const progress = {
  opening: "Opening Google Meet…", waiting: "Waiting for the host to let the Bot in…",
  captions: "Turning on captions…", listening: "Waiting for the first caption…", taking_notes: "Taking notes",
  reconnecting: "Waiting for Meet to reconnect…",
  leaving: "Leaving the meeting…", finishing: "Saving notes…",
};

const BROWSER = /chrom|brave|edge|firefox|zen|helium|librewolf|opera|vivaldi|zoom|teams|webex/i;
const EVERYTHING = "";

/** Browsers appear only while they play sound, so look again while the form is open. */
function usePrograms() {
  const [programs, setPrograms] = useState<readonly string[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let timer: number;
    let done = false;
    const look = async () => {
      try {
        const next = await shell.playingPrograms();
        if (done) return;
        setPrograms(next);
        setError("");
      } catch (reason) {
        if (done) return;
        setError(troubleOf(reason));
      }
      timer = window.setTimeout(look, 2000);
    };
    void look();
    return () => { done = true; clearTimeout(timer); };
  }, []);
  return { programs, error };
}

function Record({ tracker, busy }: { tracker: Tracker; busy: boolean }) {
  const { programs, error } = usePrograms();
  const [choice, setChoice] = useState<string | null>(null);
  const [useModel, setUseModel] = useState(false);
  const app = choice ?? programs.find((name) => BROWSER.test(name)) ?? EVERYTHING;
  // A chosen program can pause its sound. Keep it, because the recording waits for it.
  const options = app && !programs.includes(app) ? [app, ...programs] : programs;
  return (
    <form className="meet-form" onSubmit={(event) => {
      event.preventDefault();
      if (!busy) void tracker.record({ app: app || null, useModel });
    }}>
      <p>Join your call as usual. Skydocked listens on this computer and takes the notes, so nobody has to let a Bot in.</p>
      <label className="field">
        <span>Where is the call?</span>
        <select name="app" value={app} disabled={busy} onChange={(event) => setChoice(event.target.value)}>
          {options.map((name) => <option key={name} value={name}>{name}</option>)}
          <option value={EVERYTHING}>Everything this computer plays</option>
        </select>
      </label>
      {error && <p className="meet-warning" role="alert">{error}</p>}
      <p className="meet-account">{app
        ? <>Records all sound from <b>{app}</b>, including other tabs, and your microphone.</>
        : <>Records everything you hear, including music, and your microphone. If you join the call first, you can choose only its browser here.</>} Muting yourself in the call does not mute this recording.</p>
      <div className="setting-card">
        <div className="setting-row">
          <span>
            <b>Use the Bot’s model</b>
            <small>{useModel
              ? "Sends the transcript to the Bot’s model provider for a summary."
              : "Skydocked groups the words into notes on this computer."} It saves no audio.</small>
          </span>
          <Switch type="button" label="Use the Bot’s model" on={useModel} onToggle={() => setUseModel(!useModel)} />
        </div>
      </div>
      <p>Tell everyone first, because they can’t see that you record. By starting, you confirm that they agreed.</p>
      <button className="pill is-solid" type="submit" disabled={busy}>{busy ? "Starting…" : "Start recording"}</button>
    </form>
  );
}

function LiveRecording({ meeting, app, tracker, busy }: { meeting: LiveMeeting; app: string | null; tracker: Tracker; busy: boolean }) {
  const { id, status, muted, warning } = meeting;
  const ending = status === "leaving" || status === "finishing";
  return (
    <section className="meet-live">
      <p className="meet-title" role="status">{ending ? meeting.useModel ? "Writing a summary…" : "Saving notes…" : meeting.count ? "Recording" : "Recording. Waiting for the first words…"}</p>
      <p>{app ?? "Everything this computer plays"}{muted ? "" : " and your microphone"} · {meeting.useModel ? "Bot’s model" : "Local notes"}</p>
      {!ending && warning && <p className="meet-warning" role="status">{warning}</p>}
      <Preview meeting={meeting} title="Latest words" />
      {ending ? status === "finishing" && meeting.useModel && <>
        <p>Skydocked saved the transcript. You can close this window, or stop the summary and use the excerpts now.</p>
        <button className="pill" disabled={busy} onClick={() => void tracker.refresh({ kind: "skipSummary", id })}>Use saved excerpts</button>
      </> : <>
        <p>You can close this window. Keep Skydocked running and this computer awake.</p>
        <button className="pill" disabled={busy} onClick={() => void tracker.muteRecording(id, !muted)}>{muted ? "Record my microphone again" : "Mute my microphone here"}</button>
        <button className="pill is-danger" disabled={busy} onClick={() => void tracker.stopRecording(id)}>{busy ? "One moment…" : "Stop recording"}</button>
      </>}
    </section>
  );
}

function Preview({ meeting: { count, recent }, title }: { meeting: LiveMeeting; title: string }) {
  return count > 0 && (
    <div className="meet-preview setting-card">
      <h3>{title} · {count} total</h3>
      {recent.map((line, index) => <p key={index}>{line}</p>)}
    </div>
  );
}

function Live({ meeting, tracker, busy }: { meeting: LiveMeeting; tracker: Tracker; busy: boolean }) {
  const { status, code, name, chat, warning } = meeting;
  const listening = status === "taking_notes" || status === "listening";
  const ending = status === "leaving" || status === "finishing";
  const summarizing = status === "finishing" && meeting.useModel;
  const mute = () => void tracker.refresh({ kind: "mute", id: meeting.id, muted: !meeting.muted });
  const finish = (kind: "leave" | "skipSummary") => void tracker.refresh({ kind, id: meeting.id });
  return (
    <section className="meet-live">
      <p className="meet-title" role="status">{summarizing ? "Writing a summary…" : progress[status]}</p>
      <p>{name} · {code} · {meeting.useModel ? "Bot’s model" : "Local notes"}</p>
      {listening && chat === "ready" && !meeting.muted && <p>In the call, say or type “{name}, what did we decide?”</p>}
      {listening && chat !== "off" && meeting.muted && <p>{name} takes notes and answers nobody in the call.</p>}
      {listening && chat === "off" && <p>Chat replies are off.</p>}
      {listening && chat === "unavailable" && <p>Meet chat is unavailable. The Bot can still take notes.</p>}
      {!ending && warning && <p className="meet-warning" role="status">{warning}</p>}
      <Preview meeting={meeting} title="Recent captions" />
      {!ending && <p>The Bot is in the call in the background. You can close this window. Keep Skydocked running and this computer awake.</p>}
      {listening && chat !== "off" && <button className="pill" disabled={busy} onClick={mute}>{meeting.muted ? "Answer questions again" : "Stop answering questions"}</button>}
      {summarizing ? <>
        <p>The Bot has left. Skydocked saved the captions. You can close this window or stop the summary and use the excerpts now.</p>
        <button className="pill" disabled={busy} onClick={() => finish("skipSummary")}>Use saved excerpts</button>
      </> : (
        <button className="pill is-danger" disabled={busy || ending} onClick={() => finish("leave")}>
          {status === "opening" || status === "waiting" ? "Cancel join" : "Leave meeting"}
        </button>
      )}
    </section>
  );
}

function Notes({ botId, past, tracker, back }: { botId: string; past: PastMeeting; tracker: Tracker; back: () => void }) {
  const [notes, setNotes] = useState("");
  const [captions, setCaptions] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let here = true;
    if (past.hasNotes) void tracker.notes(past.id).then(
      (value) => {
        if (!here) return;
        setNotes(value.notes);
        setCaptions(value.captions);
      },
      (reason) => { if (here) setError(troubleOf(reason)); },
    );
    return () => { here = false; };
  }, [tracker, past]);
  const remove = () => ask({
    title: "Delete meeting notes?", text: "This will remove the meeting, captions, notes and linked reminders from this computer.",
    danger: true, confirm: "Delete", onSubmit: () => { back(); void tracker.refresh({ kind: "remove", id: past.id }).then(refreshReminders); },
  });
  return (
    <section className="meet-body meet-notes scrolls">
      <div className="meet-links">
        <button onClick={back}>Back to meetings</button>
        {notes && <button onClick={() => void copyText(notes, "Copied meeting notes")}>Copy notes</button>}
        <button onClick={remove}>Delete</button>
      </div>
      <h3>{kind(past)} · {when(past.startedAt)}</h3>
      {past.notice && <p className="meet-warning">{past.notice}</p>}
      {past.summary && <p>Check names, dates and commitments against the saved captions.</p>}
      {error && <p className="meet-warning" role="alert">{error}</p>}
      {past.hasNotes && !notes && !error && <p role="status">Loading notes…</p>}
      <p className="meet-text">{notes}</p>
      {remindersEnabled && notes && <details>
        <summary>Remind me about a note</summary>
        <p>Choose your own commitment. Only the private reminder appears in your chat.</p>
        {notes.split("\n").filter((line) => line.trim() && line.length <= 2000).map((line, index) =>
          <button key={index} className="meet-record" onClick={() => openReminder({ botId, source: { meeting: past.id, quote: line.trim() }, label: line.trim() })}>
            <span>{line}</span><Icon name="clock" size={16} />
          </button>)}
      </details>}
      {captions && (
        <div className="meet-links">
          <button aria-expanded={expanded} aria-controls="meet-captions" onClick={() => setExpanded(!expanded)}>
            {expanded ? "Hide captions" : "Show captions"}
          </button>
          {expanded && <button onClick={() => void copyText(captions, "Copied captions")}>Copy captions</button>}
        </div>
      )}
      <p id="meet-captions" className="meet-text" hidden={!expanded}>{expanded && captions}</p>
    </section>
  );
}
