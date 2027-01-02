import { lengthOf, nameOf, stageOf } from "../../core/meeting-report";
import type { Meeting } from "../../core/recordings";
import { closeOverlays } from "../../ui/overlay-state";
import { useWorld } from "../../ui/session";
import { Row, Section } from "../dialogs/setting-rows";
import { Icon } from "../Icon";
import { Switch } from "../Switch";
import { openMeeting } from "../pages/state";
import { askToDelete, change, overview } from "./state";
import "./recordings.css";

export function MeetingsPage() {
  overview.usePolling();
  const data = overview.useValue((value) => value);
  const trouble = overview.useTrouble();
  if (!data) return <p role="status">{trouble ? `Your meetings could not be read. ${trouble}` : "Loading your meetings…"}</p>;
  return (
    <div className="meetings-page">
      <KeepLocal on={data.keepLocal} />
      <Section title="Past meetings">
        {data.history.length ? data.history.map((meeting) => <PastMeeting key={meeting.id} meeting={meeting} />) : (
          <Row label="No meetings yet" note="In a chat, type “join the meeting” with the link. Skydocked records the call, and the report appears in that chat." />
        )}
      </Section>
      {data.profiles.length > 0 && (
        <Section title="Saved Google profiles">
          <p className="meetings-note">Skydocked used these to join calls. It no longer does, so you can remove them.</p>
          {data.profiles.map((profile) => <Profile key={profile.id} {...profile} />)}
        </Section>
      )}
    </div>
  );
}

const KeepLocal = ({ on }: { on: boolean }) => (
  <Section>
    <Row
      label="Keep every call on this computer"
      note="You get a transcript and no report. Nothing that is said in a call goes to your Bot’s provider."
    >
      <Switch large on={on} label="Keep every call on this computer" onToggle={() => void change({ kind: "keepLocal", on: !on })} />
    </Row>
  </Section>
);

const STATUS = { live: "", ready: "", none: "", writing: "Writing the report…", local: "Transcript only", failed: "The report could not be written" } as const;

function PastMeeting({ meeting }: { meeting: Meeting }) {
  const bot = useWorld(({ bots }) => bots.find(({ id }) => id === meeting.bot)?.name);
  const name = nameOf(meeting);
  const at = new Date(meeting.startedAt).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  const open = () => {
    closeOverlays();
    openMeeting(meeting.id);
  };
  return (
    <Row label={name} note={[at, lengthOf(meeting), bot, STATUS[stageOf(meeting)]].filter(Boolean).join(" · ")}>
      <button className="pill is-quiet" aria-label={`Open ${name}`} onClick={open}>Open</button>
      <button className="round" aria-label={`Delete ${name}`} title="Delete" onClick={() => askToDelete(meeting)}><Icon name="trash" size={16} /></button>
    </Row>
  );
}

function Profile({ id, bot }: { id: string; bot: string | null }) {
  const name = useWorld(({ bots }) => bots.find((each) => each.id === bot)?.name) ?? "Deleted Bot";
  return (
    <Row label={name}>
      <button className="pill is-quiet" aria-label={`Remove the Google profile of ${name}`} onClick={() => void change({ kind: "removeProfile", id })}>Remove</button>
    </Row>
  );
}
