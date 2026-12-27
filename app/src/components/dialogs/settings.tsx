import { Fragment, useEffect, useRef, useState, type ComponentType } from "react";
import { account } from "../../core/sample";
import type { World } from "../../core/types";
import type { IconName } from "../../lib/icon-paths";
import { openDialog } from "../../ui/overlay-state";
import { build } from "../../ui/build";
import { mode, useView, useWorld, view } from "../../ui/session";
import { pulledSkills } from "../../ui/skills";
import { ACCENTS, LANGUAGES, type Accent, type Density, type Theme } from "../../ui/state";
import { Avatar } from "../Avatar";
import { BoxesPage } from "../boxes/BoxesPage";
import { ByoCloudPage } from "../byo-boxes/ByoCloudPage";
import { CloudPage } from "../cloud-subscription/CloudPage";
import { Icon } from "../Icon";
import { VaultPage } from "../vault/VaultPage";
import { openBackup } from "./backup";
import { confirmReset } from "./bot-dialogs";
import { Caps } from "./Caps";
import { DesktopSections } from "./desktop-settings";
import { HomeCloud, HomeSettings, SharedWorkspaceLink } from "./home-settings";
import { Memory } from "./memory";
import { Permissions } from "./permissions";
import { Providers } from "./providers";
import { PendingCount } from "./pulled-skills";
import { Fact, PickRow, Row, Section, setPref, SwatchRow, ToggleRow, type Choice, type Swatch } from "./setting-rows";
import { openShare } from "./share";
import { Skills } from "./skills";
import { Updates } from "./updates";
import { Voice } from "./voice-settings";

export type SettingsPage = "general" | "providers" | "voice" | "home" | "account" | "cloud" | "usage" | "bots" | "memory" | "skills" | "boxes" | "byo-cloud" | "permissions" | "vault";

const LATER = "Takes effect in the desktop build";

const named = <T extends string>(values: readonly T[]) => values.map((value): Choice<T> => ({ value, label: value }));
const THEME_CHOICES: readonly Choice<Theme>[] = [
  { value: "system", label: "Follow system" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];
const BOT_COLORS = "conic-gradient(var(--bot-red-fill) 0 25%, var(--bot-amber-fill) 0 50%, var(--bot-teal-fill) 0 75%, var(--bot-purple-fill) 0)";
const ACCENT_CHOICES = ACCENTS.map((value): Swatch<Accent> => ({
  value,
  label: value,
  tone: value === "Bot color" ? BOT_COLORS : `var(--bot-${value.toLowerCase()}-fill)`,
}));
const DENSITY_CHOICES: readonly Choice<Density>[] = [
  { value: "cozy", label: "Cozy" },
  { value: "compact", label: "Compact" },
];
const LANGUAGE_CHOICES = named(LANGUAGES);
const SEND_CHOICES: readonly Choice<boolean>[] = [
  { value: false, label: "Enter" },
  { value: true, label: "Ctrl Enter" },
];
const MICROPHONE = "System default";
const MICROPHONE_CHOICES = named([MICROPHONE]);

const LaterSections = () => (
  <>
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
      <Fact label="Updates" value="Desktop app only" note="Updates apply only to the desktop app. This page shows the version it was loaded with." />
    </Section>
  </>
);

function General() {
  const theme = useView((v) => v.theme);
  const accent = useView((v) => v.prefs.accent);
  const density = useView((v) => v.prefs.density);
  const language = useView((v) => v.prefs.language);
  const modifierSend = useView((v) => v.prefs.modifierSend);
  return (
    <>
      <Section title="Appearance">
        <PickRow label="Theme" name="theme" choices={THEME_CHOICES} value={theme} onPick={(value) => view.set({ theme: value })} />
        <SwatchRow label="Accent" name="accent" choices={ACCENT_CHOICES} value={accent} onPick={(value) => setPref("accent", value)} />
        <PickRow
          label="Density" name="density" note="Space between messages and list rows" choices={DENSITY_CHOICES} value={density}
          onPick={(value) => setPref("density", value)}
        />
        <PickRow label="Language" name="language" choices={LANGUAGE_CHOICES} value={language} onPick={(value) => setPref("language", value)} />
      </Section>
      <Section title="Input">
        <ToggleRow label="Check spelling while typing" name="spelling" />
        <ToggleRow label="Word wrap" name="wordWrap" note="Wrap long lines while typing a message" />
        <PickRow
          label="Send message with" name="modifierSend" choices={SEND_CHOICES} value={modifierSend}
          onPick={(value) => setPref("modifierSend", value)}
        />
        <Row label="Exit computer viewer" note="Press twice to give control back">
          <Caps keys={["Alt", "Alt"]} />
        </Row>
        <PickRow label="Microphone" name="mic" choices={MICROPHONE_CHOICES} value={MICROPHONE} onPick={() => {}} />
      </Section>
      <Section title="Conversations">
        <Row label="Backup and import" note="Save conversations as files, or read a file back in">
          <button className="pill is-quiet" data-action="backup" onClick={openBackup}>
            Open
          </button>
        </Row>
      </Section>
      {build.desktopSettings ? (
        <>
          <DesktopSections />
          <Updates />
        </>
      ) : (
        <LaterSections />
      )}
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
      <Row label={build.reset.label} note={build.reset.note}>
        <button className="pill is-quiet" onClick={confirmReset}>
          Reset
        </button>
      </Row>
    </Section>
  </>
);

const countMessages = ({ bots, conversations }: World) =>
  bots
    .map(({ id }) => conversations[id])
    .flatMap((conversation) => (conversation?.phase === "ready" ? conversation.items : []))
    .filter(({ kind }) => kind === "text").length;

function Usage() {
  const messages = useWorld(countMessages);
  const { usage } = build;
  return (
    <Section title={usage.title}>
      <Fact label="Messages" value={String(messages)} note={usage.messages} />
      {usage.modelCalls && <Fact label="Model calls" value="0" note="No model is connected" />}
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

interface Shown {
  readonly page: SettingsPage;
  readonly skillSlug?: string | undefined;
}
/** `go` lets a page point at another page of the same Settings window. */
interface PageProps extends Pick<Shown, "skillSlug"> {
  readonly go: (page: SettingsPage) => void;
}

/** Orbit Home keeps its own plan and billing out of reach, because only a local Orbit can change them. */
const OrbitCloud = ({ go }: PageProps) =>
  mode.kind === "home" ? <HomeCloud go={go} /> : (
    <>
      <CloudPage />
      {build.desktopSettings && <SharedWorkspaceLink go={go} />}
    </>
  );

export const settingsPages: readonly { id: SettingsPage; label: string; title?: string; icon: IconName; Content: ComponentType<PageProps> }[] = [
  { id: "general", label: "General", icon: "gear", Content: General },
  { id: "providers", label: "Providers", title: "Providers & Subscriptions", icon: "globe", Content: Providers },
  { id: "voice", label: "Voice", title: "Voice-to-Text", icon: "mic", Content: Voice },
  ...(mode.kind === "local" ? [{ id: "account", label: "Account", icon: "person", Content: Account } as const] : []),
  { id: "cloud", label: "Orbit Cloud", icon: "window", Content: OrbitCloud },
  ...(build.desktopSettings ? [{ id: "home", label: "Orbit Home", title: "Orbit Home, shared workspace", icon: "globe", Content: HomeSettings } as const] : []),
  { id: "usage", label: "Usage", icon: "bars", Content: Usage },
  { id: "bots", label: "Bot", icon: "bot", Content: Roster },
  { id: "memory", label: "Memory", icon: "star", Content: Memory },
  { id: "skills", label: "Skills", icon: "page", Content: Skills },
  { id: "boxes", label: "Boxes", title: "Cloud & Self-Hosted Boxes", icon: "window", Content: BoxesPage },
  { id: "byo-cloud", label: "BYO Cloud", icon: "globe", Content: ByoCloudPage },
  { id: "permissions", label: "Permissions", icon: "shield", Content: Permissions },
  { id: "vault", label: "Vault", icon: "vault", Content: VaultPage },
];

function Settings({ first }: { first: Shown }) {
  const [shown, setShown] = useState(first);
  const nav = useRef<HTMLElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const go = (id: SettingsPage) => {
    setShown({ page: id });
    if (page.current) page.current.scrollTop = 0;
  };
  useEffect(() => nav.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus({ focusVisible: false }), []);
  useEffect(() => void pulledSkills.load(), []);
  return (
    <>
      <nav className="settings-nav" aria-label="Settings" ref={nav}>
        {settingsPages.map(({ id, label, icon }) => (
          <button
            key={id}
            data-page={id}
            aria-current={id === shown.page ? "page" : "false"}
            onClick={() => go(id)}
          >
            <Icon name={icon} size={17} />
            {label}
            {id === "skills" && <PendingCount />}
          </button>
        ))}
        <button className="pill is-quiet settings-invite" data-action="share" onClick={openShare}>
          <Icon name="people" size={16} />
          Invite teammates
        </button>
      </nav>
      <div className="settings-page scrolls" tabIndex={-1} ref={page}>
        {settingsPages.map(
          ({ id, label, title = label, Content }) =>
            id === shown.page && (
              <Fragment key={id}>
                <h2>{title}</h2>
                <Content skillSlug={shown.skillSlug} go={go} />
              </Fragment>
            ),
        )}
      </div>
    </>
  );
}

export const openSettings = (page: SettingsPage = "general", skillSlug?: string) =>
  openDialog({ className: "dialog-wide dialog-settings", label: "Settings", body: <Settings first={{ page, skillSlug }} /> });
