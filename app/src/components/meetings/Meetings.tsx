import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { GuestEntry, LiveMeeting, MeetingOffer, Meetings, PastMeeting } from "../../core/meetings";
import type { Bot } from "../../core/types";
import { useStore } from "../../lib/store";
import { isNative, troubleOf } from "../../native/bridge";
import { registeredBots } from "../../native/roster";
import { copyText } from "../../ui/actions";
import { closeDialog, openDialog, toast } from "../../ui/overlay-state";
import { changingChat, chatChange, useWorld } from "../../ui/session";
import { Avatar } from "../Avatar";
import { BrowserSetup } from "../browser-setup/BrowserSetup";
import { Field, ask } from "../dialogs/form";
import { openEditAvatar } from "../dialogs/look-picker";
import { Icon } from "../Icon";
import { openReminder } from "../reminders/Editor";
import { enabled as remindersEnabled, refreshReminders } from "../reminders/client";
import { Switch } from "../Switch";
import { useAvatarVideo } from "./AvatarVideo";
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
  const label = active ? "View meeting" : "Add meeting";
  return (
    <button className="pill meet-open" data-active={active} aria-label={label} title={label} onClick={open}>
      <Icon name="calendar" size={16} />
      <span>{label}</span>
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
        ? <Live botId={bot.id} meeting={data.active} tracker={tracker} busy={busy} />
        : <Join bot={bot} tracker={tracker} data={data} busy={busy} />)}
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

const guestName = (name: string) => name + " (AI Bot) - transcribing";

// The avatar follows edits in Skydocked. The name for this call comes from the invitation or meeting.
function MeetingIdentity({ botId, children, editable }: { botId: string; children: ReactNode; editable?: boolean }) {
  const bot = useWorld((world) => world.bots.find(({ id }) => id === botId));
  return (
    <div className="meet-identity">
      {bot && <Avatar bot={bot} size="40px" label={`${bot.name}’s Skydocked avatar`} />}
      <div>
        {children}
        {bot && editable && <div className="meet-links">
          <button type="button" onClick={() => openEditAvatar(botId)}>Change avatar</button>
          <span>Shown in Skydocked</span>
        </div>}
      </div>
    </div>
  );
}

function GuestIdentity({ botId, name }: { botId: string; name: string }) {
  return <MeetingIdentity botId={botId} editable>
    <p>Joining as a guest, <b>{guestName(name)}</b>.</p>
  </MeetingIdentity>;
}

function Join({ bot, tracker, data, busy }: { bot: Bot; tracker: Tracker; data: Meetings; busy: boolean }) {
  const [link, setLink] = useState("");
  const [consent, setConsent] = useState(false);
  const [replies, setReplies] = useState(false);
  const [useModel, setUseModel] = useState(false);
  const [useProfile, setUseProfile] = useState(false);
  if (useProfile && !data.hasProfile) setUseProfile(false);
  const signedIn = data.hasProfile && useProfile;
  const video = useAvatarVideo(bot.id, !!data.supportsAvatarVideo && !signedIn && data.available && !!link.trim(), busy, data.supportsAvatarMotion);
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
      if (!consent || !link.trim() || data.signingIn || busy || video.blocked) return;
      void tracker.refresh({ kind: "join", options: { link: link.trim(), signedIn, consent, replies, useModel, ...video.options } });
    }}>
      <Field label="Google Meet link" name="meeting" placeholder="https://meet.google.com/abc-defg-hij" type="url" autoFocus
        required maxLength={2048} spellCheck={false} value={link} onChange={(event) => setLink(event.target.value)} />
      <div className="meet-account">
        {signedIn
          ? <p>Joining with the Google account you saved for {name}. If it is your own account, {name} joins next to you as you, and its chat replies appear under your name.</p>
          : <GuestIdentity botId={bot.id} name={name} />}
        {video.control}
        {data.guestWindow && !signedIn && <p>You’ll enter this name and click Join in a separate guest window. Keep it open during the call.</p>}
        {(data.canSignIn || data.hasProfile || data.signingIn) && <details>
          <summary>Profile options</summary>
          {data.signingIn ? <p role="status">Sign in with the Bot’s Google account, then close the Chrome window.</p> : (
            <>
              {data.hasProfile && (
                <label className="meet-choice">
                  <input type="checkbox" checked={signedIn} onChange={() => setUseProfile(!signedIn)} />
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
        </details>}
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
      <button className="pill is-solid" type="submit" disabled={!link.trim() || !consent || busy || data.signingIn || video.blocked}>Join meeting</button>
    </form>
  );
}

const progress = {
  guest_window: "Finish joining in the guest window",
  refused: "Couldn’t join Google Meet",
  opening: "Opening Google Meet…", requesting: "Requesting entry…", waiting: "Waiting for the host to let the Bot in…",
  captions: "In the call, turning on captions…", listening: "In the call, waiting for captions…", taking_notes: "Taking notes",
  reconnecting: "Waiting for Meet to reconnect…",
  leaving: "Leaving the meeting…", finishing: "Saving notes…",
};
const automaticProgress = {
  loading: "Waiting for the guest form…",
  media: "Preparing meeting controls…",
  guest: "Choosing guest access…",
  sign_in: "Staying signed out while the guest form loads…",
  name: "Entering the guest name…",
  ready: "Guest name ready",
};

/** Moves the window the user clicks in. The call goes on either way. */
function useTabMove(id: string, tracker: Tracker, visible: boolean) {
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState("");
  const move = async () => {
    setMoving(true);
    try {
      await tracker.privateTab(id, visible ? "dock" : "popOut");
      tracker.sync();
      setError("");
    } catch (reason) { setError(troubleOf(reason)); }
    finally { setMoving(false); }
  };
  return { moving, error, setError, move };
}

function HiddenChrome({ id, tracker, visible, ready }: { id: string; tracker: Tracker; visible: boolean; ready: boolean }) {
  const { moving, error, move } = useTabMove(id, tracker, visible);
  return <>
    <button className={ready && !visible ? "pill is-solid" : "pill"} disabled={moving} onClick={() => void move()}>{visible ? "Hide Meet" : "Show Meet"}</button>
    {error && <p role="status" className="meet-warning">{error}</p>}
    {visible && <p>Closing the Meet window ends the call. Choose <b>Hide Meet</b> to put it away.</p>}
  </>;
}

function GuestSteps({ name, guestPrompt, assisted, avatarVideo, integrated, tabVisible }: LiveMeeting) {
  const browser = integrated ? "the private tab" : "Chrome";
  if (assisted && !integrated && tabVisible !== undefined) return <p role="status">
    {guestPrompt !== "ready" ? <>I’m preparing the guest form. If this takes more than a few seconds, choose <b>Show Meet</b> to see what Meet is asking. </>
      : !tabVisible && <>Choose <b>Show Meet</b>. </>}
    {(guestPrompt === "ready" || tabVisible) && <>Check that the name is <b>{guestName(name)}</b>, then click <b>Ask to join</b> or <b>Join now</b> in Meet within five minutes. </>}
    I’ll put the window away once Meet confirms your request.
  </p>;
  if (assisted) return <>
    <p role="status">
      {integrated && tabVisible === false && <>Choose <b>Pop out tab</b> to finish joining. </>}
      {guestPrompt === "ready" ? <>Check <b>{guestName(name)}</b> in {browser}. </> :
        guestPrompt === "name" ? <>Paste <b>{guestName(name)}</b> into <b>Your name</b>. </> :
        <>Keep {browser} open. I’ll prepare the guest form. </>}
      Choose <b>Ask to join</b> or <b>Join now</b> yourself within five minutes.
    </p>
    {guestPrompt === "name" && <button className="pill" onClick={() => void copyText(guestName(name), "Copied guest name")}>Copy guest name</button>}
  </>;
  return <>
    <p role="status">
      {!avatarVideo && guestPrompt === "media" && <>Choose <b>Continue without microphone and camera</b> in Meet. </>}
      {guestPrompt === "guest" && <>Choose <b>Continue as guest</b> in Meet. </>}
      {!avatarVideo && !guestPrompt && <>Continue without the microphone and camera. Choose <b>Continue as guest</b> if asked. </>}
      Paste <b>{guestName(name)}</b> into <b>Your name</b> and choose <b>Ask to join</b> or <b>Join now</b> within five minutes.
    </p>
    <button className="pill" onClick={() => void copyText(guestName(name), "Copied guest name")}>Copy guest name</button>
  </>;
}

function PrivateTab({ id, tracker, visible }: { id: string; tracker: Tracker; visible: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [frame, setFrame] = useState("");
  const { moving, error, setError, move } = useTabMove(id, tracker, visible);
  useEffect(() => {
    if (!expanded || moving) return;
    let done = false;
    let timer: number;
    const paint = async () => {
      if (document.hidden) setFrame("");
      else {
        try {
          const next = await tracker.privateTab(id, "preview");
          if (done) return;
          setFrame(document.hidden ? "" : next.jpeg ?? "");
          setError("");
        } catch {
          if (done) return;
          setFrame("");
          setError("Preview unavailable. You can still open the Meet controls.");
          return;
        }
      }
      timer = window.setTimeout(paint, 1000);
    };
    void paint();
    return () => { done = true; clearTimeout(timer); };
  }, [id, tracker, expanded, moving, setError]);
  return <div className="meet-private">
    <b>Private tab · meet.google.com</b>
    {expanded && (frame
      ? <img src={"data:image/jpeg;base64," + frame} alt="Live preview of the private Google Meet tab" />
      : !error && <span>Loading preview…</span>)}
    <div className="meet-links">
      <button aria-expanded={expanded} onClick={() => { setFrame(""); setError(""); setExpanded(!expanded); }}>
        {expanded ? "Hide preview" : "Show preview"}
      </button>
      <button disabled={moving} onClick={() => void move()}>{visible ? "Dock tab" : "Pop out tab"}</button>
    </div>
    {error && <span role="status" className="meet-warning">{error}</span>}
    {visible ? <span>Dock to hide the window. Closing it ends the call.</span>
      : <span>Pop out for Meet controls and local speech options.</span>}
    {!expanded && <span>The preview may show participants and shared screens.</span>}
  </div>;
}

function Live({ botId, meeting, tracker, busy }: { botId: string; meeting: LiveMeeting; tracker: Tracker; busy: boolean }) {
  const { status, code, name, chat, warning, recent, count } = meeting;
  const inBackground = !meeting.integrated && meeting.tabVisible !== undefined;
  const isReady = status === "guest_window" && meeting.guestPrompt === "ready";
  const tab = meeting.tabVisible !== undefined && (inBackground
    ? <HiddenChrome key={meeting.id} id={meeting.id} tracker={tracker} visible={meeting.tabVisible} ready={isReady} />
    : <PrivateTab key={meeting.id} id={meeting.id} tracker={tracker} visible={meeting.tabVisible} />);
  if (status === "refused") return (
    <section className="meet-live">
      <p className="meet-title" role="status">{progress.refused}</p>
      <p className="meet-warning">{warning}</p>
      {tab}
      <p>{meeting.integrated ? "The private tab is offline." : "The guest window is offline so you can read Meet’s message."} The Bot won’t try again.</p>
      <button className="pill" disabled={busy} onClick={() => void tracker.refresh({ kind: "leave", id: meeting.id })}>
        {meeting.integrated ? "Close private tab" : "Close guest window"}
      </button>
    </section>
  );
  const listening = status === "taking_notes" || status === "listening" || status === "captions";
  const ending = status === "leaving" || status === "finishing";
  const summarizing = status === "finishing" && meeting.useModel;
  const automatic = status === "opening" && meeting.guestPrompt;
  const mute = () => void tracker.refresh({ kind: "mute", id: meeting.id, muted: !meeting.muted });
  const finish = (kind: "leave" | "skipSummary") => void tracker.refresh({ kind, id: meeting.id });
  return (
    <section className="meet-live">
      <MeetingIdentity botId={botId}>
        <p className="meet-title" role="status">{summarizing ? "Writing a summary…" : automatic ? automaticProgress[automatic]
          : inBackground && status === "guest_window" ? isReady ? "Ready for you to join" : "Preparing Google Meet…" : progress[status]}</p>
        <p>{name} · {code} · {meeting.useModel ? "Bot’s model" : "Local notes"}</p>
      </MeetingIdentity>
      {meeting.avatarVideo && !ending && <p>{status === "guest_window"
        ? "I’ll start avatar video if Meet allows it. Continue without the microphone and check for the avatar before joining."
        : "Avatar video is selected. Meet controls whether other participants see it."}</p>}
      {!ending && !inBackground && tab}
      {automatic && <p>{!meeting.integrated && "Keep the guest window open. "}The Bot will request entry once as <b>{guestName(name)}</b>.</p>}
      {status === "guest_window" && <GuestSteps {...meeting} />}
      {!ending && inBackground && tab}
      {status === "requesting" && <p>Meet hasn’t confirmed entry yet. The host may not see a request.</p>}
      {status === "waiting" && <p>{meeting.signedIn
        ? <>Ask the host to admit the Bot under its Google display name in People.</>
        : <>The host can check People for <b>{guestName(name)}</b> and choose Admit or Bring in if listed.</>}</p>}
      {listening && chat === "ready" && !meeting.muted && <p>In the call, say or type “{name}, what did we decide?”</p>}
      {listening && chat !== "off" && meeting.muted && <p>{name} takes notes and answers nobody in the call.</p>}
      {listening && chat === "off" && <p>Chat replies are off.</p>}
      {listening && chat === "unavailable" && <p>Meet chat is unavailable. The Bot can still take notes.</p>}
      {!ending && warning && <p className="meet-warning" role="status">{warning}</p>}
      {count > 0 && (
        <div className="meet-preview setting-card">
          <h3>Recent captions · {count} total</h3>
          {recent.map((line, index) => <p key={index}>{line}</p>)}
        </div>
      )}
      {!ending && <p>Keep Skydocked running and this computer awake.</p>}
      {!ending && chat !== "off" && <button className="pill" disabled={busy} onClick={mute}>{meeting.muted ? "Answer questions again" : "Stop replying"}</button>}
      {summarizing ? <>
        <p>The Bot has left. Skydocked saved the captions. You can close this window or stop the summary and use the excerpts now.</p>
        <button className="pill" disabled={busy} onClick={() => finish("skipSummary")}>Use saved excerpts</button>
      </> : (
        <button className="pill is-danger" disabled={busy || ending} onClick={() => finish("leave")}>
          {status === "opening" || status === "guest_window" || status === "requesting" || (status === "waiting" && !count) ? "Cancel join" : "Leave meeting"}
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

// Meeting text can contain somebody else's instructions or Markdown. Only daemon metadata can create controls.
export function MeetingMessage({ botId, text, meeting }: { botId: string; text: string; meeting: { id?: string | undefined; card: boolean } }) {
  const tracker = useContext(Current);
  const ready = useReady(botId);
  const { id, card } = meeting;
  return (
    <section className="meet-message">
      {!card && <p className="meet-text">{text}</p>}
      {id && (tracker && ready
        ? <MeetingRecord tracker={tracker} id={id} botId={botId} card={card} />
        : card && <p>Open this Bot’s local chat to manage Google Meet.</p>)}
    </section>
  );
}

function MeetingRecord({ tracker, id, botId, card }: { tracker: Tracker; id: string; botId: string; card: boolean }) {
  const { data, busy, error, revision } = useStore(tracker.state, (value) => value);
  const [initial] = useState(revision);
  useEffect(tracker.sync, [tracker, id]);
  const past = data?.history.find((entry) => entry.id === id);
  const open = () => past && openDialog({
    className: "dialog-meetings", title: "Google Meet", icon: "calendar",
    body: <Notes tracker={tracker} botId={botId} past={past} back={closeDialog} />,
  });
  if (past) return <>
    {card && <p>{past.notice || "Meeting ended"} · {when(past.startedAt)}</p>}
    {past.hasNotes && <div className="meet-links"><button onClick={open}>View saved notes</button></div>}
  </>;
  if (!card) return null;
  if (data && data.active?.id !== id && data.offer?.id !== id && revision !== initial) return <p>This invitation is closed.</p>;
  return <div className="meet-card setting-card">
    <h3><Icon name="calendar" size={16} /> Google Meet</h3>
    {error && <p role="alert" className="meet-warning">{error} <button disabled={busy} onClick={() => void tracker.refresh()}>Refresh</button></p>}
    {data?.active?.id === id
      ? <Live botId={botId} meeting={data.active} tracker={tracker} busy={busy} />
      : data?.offer?.id === id
        ? <Invitation key={data.offer.token} botId={botId} offer={data.offer} data={data} tracker={tracker} busy={busy} />
        : !error && <p role="status">Checking meeting…</p>}
  </div>;
}

function Invitation({ botId, offer, data, tracker, busy }: { botId: string; offer: MeetingOffer; data: Meetings; tracker: Tracker; busy: boolean }) {
  const { codes, name, id, token } = offer;
  const [code, setCode] = useState(codes.length === 1 ? codes[0]! : "");
  const [entry, setEntry] = useState<GuestEntry>(data.guestEntry ?? "assisted");
  const canChoose = data.guestWindow && data.guestEntry !== "manual";
  const methods: [GuestEntry, string][] = [];
  if (data.assistedBackground) methods.push(["assistedBackground", "Assisted in the background"]);
  if (data.integrated) methods.push(["integrated", "Integrated private browser (Electron)"]);
  if (data.integratedAssisted) methods.push(["integratedAssisted", "Assisted in the private tab"]);
  // Older daemons have a single automatic mode and do not report the browser.
  if (data.guestElectron === undefined) methods.push(["automatic", "Automatic (experimental)"]);
  else {
    const chrome = !data.guestElectron && data.guestEntry === "automatic" ? "automatic" : "automaticChrome";
    methods.push([chrome, "Automatic in Chrome"]);
    if (data.guestElectron) methods.push(["automatic", "Automatic in Electron (experimental)"]);
  }
  methods.push(["assisted", "Assisted"], ["manual", "Manual"]);
  const video = useAvatarVideo(botId, !!data.supportsAvatarVideo && data.available && !!code, busy, data.supportsAvatarMotion);
  const disabled = busy || !code || data.signingIn || video.blocked;
  const choose = (mode: "notes" | "replies") => void tracker.refresh({
    kind: "decide", id, choice: { mode, token, code, useModel: true, ...(canChoose && { entry }), ...video.options },
  });
  return <>
    {codes.length === 1 ? <span>{code}</span> : (
      <fieldset>
        <legend>Which meeting should I join?</legend>
        {codes.map((value) => <label className="meet-choice" key={value}>
          <input type="radio" name={id} checked={value === code} onChange={() => setCode(value)} />{value}
        </label>)}
      </fieldset>
    )}
    {!data.available ? <BrowserSetup onReady={tracker.sync} /> : <>
      <GuestIdentity botId={botId} name={name} />
      {canChoose && <fieldset disabled={busy}>
        <legend>How should I join?</legend>
        {methods.map(([method, label]) => (
          <label key={method} className="meet-choice">
            <input type="radio" name={"entry-" + id} checked={entry === method} onChange={() => setEntry(method)} />
            {label}
          </label>
        ))}
      </fieldset>}
      {video.control}
      {data.guestWindow && <p>{!canChoose || entry === "manual"
        ? "You’ll finish joining in a guest window on this computer. Keep it open during the call."
        : entry === "integrated"
          ? <>I’ll open a private tab in Skydocked, fill in my name and request entry once. The host may need to admit me. You can preview the tab here.</>
        : entry === "integratedAssisted"
          ? <>I’ll pop out the private tab and fill in my name. You click <b>Ask to join</b> or <b>Join now</b>. You can dock the tab again after that.</>
        : entry === "assistedBackground"
          ? <>I’ll open Chrome out of sight and fill in my name. When I’m ready, choose <b>Show Meet</b> here, then click <b>Ask to join</b> or <b>Join now</b> yourself. I’ll put the window away after that.</>
        : entry === "assisted"
          ? <>I’ll fill in my name in Chrome. You click <b>Ask to join</b> or <b>Join now</b>. Keep Chrome open during the call.</>
          : <>I’ll fill in my name and click <b>Ask to join</b> or <b>Join now</b> automatically, once. Keep the guest window open. The host may need to admit me.</>}</p>}
      <b>Can people talk to me in this call?</b>
      <p>The microphone and physical camera stay blocked. If allowed, I’ll answer spoken or typed questions in public Meet chat.</p>
      <p>I save notes and captions here. I send captions to {offer.provider || "my model provider"} for your recap, plus questions if enabled. Get everyone’s permission first.</p>
      {data.signingIn && <p role="status">Waiting for the other browser window to close…</p>}
      <button className="pill is-solid" disabled={disabled} onClick={() => choose("notes")}>Just take notes</button>
      <button className="pill" disabled={disabled} onClick={() => choose("replies")}>Let people talk to me</button>
    </>}
    <div className="meet-links"><button disabled={busy} onClick={() => void tracker.refresh({ kind: "decide", id, choice: { mode: "cancel" } })}>Cancel</button></div>
  </>;
}
