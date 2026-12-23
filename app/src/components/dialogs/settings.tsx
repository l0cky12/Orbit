import { Fragment, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { account } from "../../core/sample";
import type { World } from "../../core/types";
import type { IconName } from "../../lib/icon-paths";
import { useCapture } from "../../ui/capture";
import { openDialog, openMenu } from "../../ui/overlay-state";
import { useView, useWorld, view } from "../../ui/session";
import { ACCENTS, LANGUAGES, type Prefs, type Theme, type Toggle } from "../../ui/state";
import { Avatar } from "../Avatar";
import { Icon } from "../Icon";
import { Switch } from "../Switch";
import { confirmReset } from "./bot-dialogs";
import { Caps } from "./Caps";
import { openShare } from "./share";

export type SettingsPage = "general" | "account" | "usage" | "bots" | "permissions" | "vault";

const LATER = "Takes effect in the desktop build";

const Section = ({ title, children }: { title?: string; children: ReactNode }) => (
  <section>
    {title && <h3>{title}</h3>}
    <div className="setting-card">{children}</div>
  </section>
);

interface RowProps {
  label: string;
  note?: string | undefined;
  lead?: ReactNode;
  children: ReactNode;
}
const Row = ({ label, note, lead, children }: RowProps) => (
  <div className="setting-row">
    {lead}
    <span>
      <b>{label}</b>
      {note && <small>{note}</small>}
    </span>
    {children}
  </div>
);

const Fact = ({ label, value, note, lead }: Omit<RowProps, "children"> & { value: string }) => (
  <Row label={label} note={note} lead={lead}>
    <span className="fact">{value}</span>
  </Row>
);

const setPref = <K extends keyof Prefs>(key: K, value: Prefs[K]) => view.set({ prefs: { ...view.get().prefs, [key]: value } });

function ToggleRow({ label, name, note }: { label: string; name: Toggle; note?: string }) {
  const on = useView((v) => v.prefs[name]);
  return (
    <Row label={label} note={note}>
      <Switch large on={on} label={label} data={{ "data-toggle": name }} onToggle={() => setPref(name, !on)} />
    </Row>
  );
}

interface Choice<T> {
  readonly value: T;
  readonly label: string;
}
interface PickRowProps<T> {
  label: string;
  name: string;
  choices: readonly Choice<T>[];
  value: T;
  onPick: (value: T) => void;
}
function PickRow<T>({ label, name, choices, value, onPick }: PickRowProps<T>) {
  const entries = choices.map((choice) => ({ label: choice.label, checked: choice.value === value, run: () => onPick(choice.value) }));
  return (
    <Row label={label}>
      <button
        className="select"
        data-pick={name}
        aria-haspopup="menu"
        onClick={(event) => openMenu(event.currentTarget, entries, { side: "end", width: 170 })}
      >
        {choices.find((choice) => choice.value === value)?.label}
        <Icon name="chevronDown" size={13} />
      </button>
    </Row>
  );
}

const named = <T extends string>(values: readonly T[]) => values.map((value): Choice<T> => ({ value, label: value }));
const THEME_CHOICES: readonly Choice<Theme>[] = [
  { value: "system", label: "Follow system" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];
const ACCENT_CHOICES = named(ACCENTS);
const LANGUAGE_CHOICES = named(LANGUAGES);
const SEND_CHOICES: readonly Choice<boolean>[] = [
  { value: false, label: "Enter" },
  { value: true, label: "Ctrl Enter" },
];
const MICROPHONE = "System default";
const MICROPHONE_CHOICES = named([MICROPHONE]);

function General() {
  const theme = useView((v) => v.theme);
  const accent = useView((v) => v.prefs.accent);
  const language = useView((v) => v.prefs.language);
  const modifierSend = useView((v) => v.prefs.modifierSend);
  const hideLanguage = useCapture((c) => c.hideLanguage);
  return (
    <>
      <Section title="Appearance">
        <PickRow label="Theme" name="theme" choices={THEME_CHOICES} value={theme} onPick={(value) => view.set({ theme: value })} />
        <PickRow label="Accent" name="accent" choices={ACCENT_CHOICES} value={accent} onPick={(value) => setPref("accent", value)} />
        {!hideLanguage && (
          <PickRow label="Language" name="language" choices={LANGUAGE_CHOICES} value={language} onPick={(value) => setPref("language", value)} />
        )}
      </Section>
      <Section title="Input">
        <ToggleRow label="Check spelling while typing" name="spelling" />
        <PickRow
          label="Send message with" name="modifierSend" choices={SEND_CHOICES} value={modifierSend}
          onPick={(value) => setPref("modifierSend", value)}
        />
        <Row label="Exit computer viewer" note="Press twice to give control back">
          <Caps keys={["Alt", "Alt"]} />
        </Row>
        {/* No microphone is used, so there is one choice and nothing to store. */}
        <PickRow label="Microphone" name="mic" choices={MICROPHONE_CHOICES} value={MICROPHONE} onPick={() => {}} />
      </Section>
      <Section title="Point and Chat">
        <ToggleRow label="Keyboard shortcut" name="chatShortcut" note={LATER} />
        <Row label="Shortcut keys">
          <Caps keys={["Super", "Space"]} />
        </Row>
        <ToggleRow label="Open at login" name="login" note={LATER} />
        <ToggleRow label="Start a voice chat when Point and Chat opens" name="voiceOnPoint" note={LATER} />
        <ToggleRow label="Show in system tray" name="tray" note={LATER} />
      </Section>
      <Section title="Notifications">
        <ToggleRow label="Desktop notifications" name="notify" note={LATER} />
        <ToggleRow label="Play a sound" name="sound" note={LATER} />
      </Section>
      <Section title="Updates">
        <ToggleRow label="Update automatically" name="autoUpdate" note={LATER} />
        <Fact label="Version" value="Milestone 2 build" />
      </Section>
    </>
  );
}

const Account = () => (
  <>
    <Section title="Profile">
      <Fact label="Name" value={account.name} />
      <Fact label="Plan" value={account.plan} note="This person is fictional" />
    </Section>
    <Section>
      <Row label="Sample data" note="Replace everything saved on this computer">
        <button className="pill is-quiet" onClick={confirmReset}>
          Reset
        </button>
      </Row>
    </Section>
  </>
);

const countMessages = ({ conversations }: World) =>
  Object.values(conversations)
    .flatMap((conversation) => (conversation.phase === "ready" ? conversation.items : []))
    .filter(({ kind }) => kind === "text").length;

function Usage() {
  const messages = useWorld(countMessages);
  return (
    <Section title="This month">
      <Fact label="Messages" value={String(messages)} note="Counted from the demo conversations" />
      <Fact label="Model calls" value="0" note="No model is connected" />
    </Section>
  );
}

function Roster() {
  const bots = useWorld((world) => world.bots);
  return (
    <Section title="Roster">
      {bots.map((bot) => (
        <Fact
          key={bot.id}
          lead={<Avatar bot={bot} size="26px" />}
          label={bot.name}
          value={bot.shared ? "Shared room" : bot.primary ? "Primary" : ""}
        />
      ))}
    </Section>
  );
}

const Permissions = () => (
  <Section title="Without asking, Bots may">
    <ToggleRow label="Read connected apps" name="reads" />
    <ToggleRow label="Write to connected apps" name="writes" note="Off means every write shows an approval card" />
  </Section>
);

const Vault = () => (
  <Section title="Stored keys">
    <Fact label="Nothing stored" value="" note="API keys will live in the system keyring, not in this window" />
  </Section>
);

export const settingsPages: readonly { id: SettingsPage; label: string; icon: IconName; Content: ComponentType }[] = [
  { id: "general", label: "General", icon: "gear", Content: General },
  { id: "account", label: "Account", icon: "person", Content: Account },
  { id: "usage", label: "Usage", icon: "bars", Content: Usage },
  { id: "bots", label: "Bot", icon: "bot", Content: Roster },
  { id: "permissions", label: "Permissions", icon: "shield", Content: Permissions },
  { id: "vault", label: "Vault", icon: "vault", Content: Vault },
];

function Settings({ first }: { first: SettingsPage }) {
  const [shown, setShown] = useState(first);
  const nav = useRef<HTMLElement>(null);
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => nav.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus({ focusVisible: false }), []);
  return (
    <>
      <nav className="settings-nav" aria-label="Settings" ref={nav}>
        {settingsPages.map(({ id, label, icon }) => (
          <button
            key={id}
            data-page={id}
            aria-current={id === shown ? "page" : "false"}
            onClick={() => {
              setShown(id);
              if (page.current) page.current.scrollTop = 0;
            }}
          >
            <Icon name={icon} size={17} />
            {label}
          </button>
        ))}
        <button className="pill is-quiet settings-invite" data-action="share" onClick={openShare}>
          <Icon name="people" size={16} />
          Invite teammates
        </button>
      </nav>
      <div className="settings-page scrolls" tabIndex={-1} ref={page}>
        {settingsPages.map(
          ({ id, label, Content }) =>
            id === shown && (
              <Fragment key={id}>
                <h2>{label}</h2>
                <Content />
              </Fragment>
            ),
        )}
      </div>
    </>
  );
}

export const openSettings = (page: SettingsPage = "general") =>
  openDialog({ className: "dialog-wide dialog-settings", label: "Settings", body: <Settings first={page} /> });
