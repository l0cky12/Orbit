import { Fragment, useEffect, useRef, useState, type ComponentType } from "react";
import { defaultBot } from "../../core/default-bot";
import { account } from "../../core/sample";
import type { IconName } from "../../lib/icon-paths";
import { closeDialog, openDialog } from "../../ui/overlay-state";
import { build } from "../../ui/build";
import { core, mode, routineSuggestions, useView, useWorld, view } from "../../ui/session";
import { ACCENTS, type Accent, type Density, type Theme } from "../../ui/state";
import { Avatar } from "../Avatar";
import { BoxesPage } from "../boxes/BoxesPage";
import { ByoCloudPage } from "../byo-boxes/ByoCloudPage";
import { CloudPage } from "../cloud-subscription/CloudPage";
import { Icon } from "../Icon";
import { openOnboarding } from "../onboarding/Onboarding";
import { RoutineSuggestionSettings } from "../routines/suggestions/Settings";
import { SkillsPage } from "../skills/SkillsPage";
import { VaultPage } from "../vault/VaultPage";
import { openBackup } from "./backup";
import { confirmReset } from "./bot-dialogs";
import { Caps } from "./Caps";
import { DesktopSections } from "./desktop-settings";
import { HomeCloud, HomeSettings, SharedWorkspaceLink } from "./home-settings";
import { Memory } from "./memory";
import { CloudNetwork, Permissions } from "./permissions";
import { Providers } from "./providers";
import { Fact, PickRow, Row, Section, setPref, SwatchRow, ToggleRow, type Choice, type Swatch } from "./setting-rows";
import { openShare } from "./share";
import { Updates } from "./updates";
import { Usage } from "./usage";
import { Voice } from "./voice-settings";

export type SettingsPage = "general" | "providers" | "voice" | "home" | "account" | "cloud" | "usage" | "bots" | "memory" | "skills" | "boxes" | "byo-cloud" | "permissions" | "vault";

const LATER = "Takes effect in the desktop build";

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
const SEND_CHOICES: readonly Choice<boolean>[] = [
  { value: false, label: "Enter" },
  { value: true, label: "Ctrl Enter" },
];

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

function setUpAgain() {
  closeDialog();
  openOnboarding();
}

function General() {
  const theme = useView((v) => v.theme);
  const accent = useView((v) => v.prefs.accent);
  const density = useView((v) => v.prefs.density);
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
      </Section>
      <Section title="Conversations">
        <Row label="Backup and import" note="Save conversations as files, or read a file back in">
          <button className="pill is-quiet" data-action="backup" onClick={openBackup}>
            Open
          </button>
        </Row>
      </Section>
      <Section title="Setup">
        <Row label="Set up Skydocked" note="Connect an AI account and check that your Bots can answer">
          <button className="pill is-quiet" data-action="open-onboarding" onClick={setUpAgain}>
            Open
          </button>
        </Row>
      </Section>
      {routineSuggestions && <RoutineSuggestionSettings suggestions={routineSuggestions} />}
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
      <Fact lead={<Icon name="skydocked" size={24} />} label="Name" value={account.name} />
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

function Roster() {
  const bots = useWorld((world) => world.bots);
  const chosen = defaultBot(bots);
  const choices = bots.filter((bot) => !bot.shared && (!bot.hidden || bot === chosen)).map(({ id, name }) => ({ value: id, label: name }));
  return (
    <>
      {chosen && (
        <Section>
          <PickRow
            label="Default bot" name="defaultBot" note="Skydocked opens on this bot and keeps it at the top of the sidebar"
            choices={choices} value={chosen.id} onPick={core.setDefaultBot}
          />
        </Section>
      )}
      <Section title="Roster">
        {bots.map((bot) => (
          <Fact
            key={bot.id}
            lead={<Avatar bot={bot} size="26px" />}
            label={bot.name}
            value={bot.shared ? "Shared room" : bot === chosen ? "Default" : ""}
          />
        ))}
      </Section>
    </>
  );
}

/** `go` lets a page point at another page of the same Settings window. */
interface PageProps {
  readonly go: (page: SettingsPage) => void;
  readonly find?: string | undefined;
}

/** Skydocked Home keeps its own plan and billing out of reach, because only a local Skydocked can change them. */
const OrbitCloud = ({ go }: PageProps) =>
  mode.kind === "home" ? <><HomeCloud go={go} /><CloudNetwork /></> : (
    <>
      <CloudPage />
      <CloudNetwork />
      {build.desktopSettings && <SharedWorkspaceLink go={go} />}
    </>
  );

export const settingsPages: readonly { id: SettingsPage; label: string; title?: string; icon: IconName; Content: ComponentType<PageProps> }[] = [
  { id: "general", label: "General", icon: "gear", Content: General },
  { id: "providers", label: "Providers", title: "", icon: "globe", Content: Providers },
  { id: "voice", label: "Voice", icon: "mic", Content: Voice },
  ...(mode.kind === "local" ? [{ id: "account", label: "Account", icon: "person", Content: Account } as const] : []),
  { id: "cloud", label: "Skydocked Cloud", icon: "window", Content: OrbitCloud },
  ...(build.desktopSettings ? [{ id: "home", label: "Skydocked Home", title: "Skydocked Home, shared workspace", icon: "globe", Content: HomeSettings } as const] : []),
  { id: "usage", label: "Usage", icon: "bars", Content: Usage },
  { id: "bots", label: "Bot", icon: "bot", Content: Roster },
  { id: "memory", label: "Memory", icon: "star", Content: Memory },
  { id: "skills", label: "Skills", title: "", icon: "page", Content: SkillsPage },
  { id: "boxes", label: "Boxes", title: "", icon: "window", Content: BoxesPage },
  { id: "byo-cloud", label: "BYO Cloud", icon: "globe", Content: ByoCloudPage },
  { id: "permissions", label: "Permissions", icon: "shield", Content: Permissions },
  { id: "vault", label: "Vault", icon: "vault", Content: VaultPage },
];

function Settings({ first, find }: { first: SettingsPage; find?: string | undefined }) {
  const [shown, setShown] = useState(first);
  const nav = useRef<HTMLElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const go = (id: SettingsPage) => {
    setShown(id);
    if (page.current) page.current.scrollTop = 0;
  };
  useEffect(() => nav.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus({ focusVisible: false }), []);
  return (
    <>
      <nav className="settings-nav" aria-label="Settings" ref={nav}>
        {settingsPages.map(({ id, label, icon }) => (
          <button
            key={id}
            data-page={id}
            aria-current={id === shown ? "page" : "false"}
            onClick={() => go(id)}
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
          ({ id, label, title = label, Content }) =>
            id === shown && (
              <Fragment key={id}>
                {title && <h2>{title}</h2>}
                <Content go={go} find={id === first ? find : undefined} />
              </Fragment>
            ),
        )}
      </div>
    </>
  );
}

/** `find` is what the page searches for when it opens. */
export const openSettings = (page: SettingsPage = "general", find?: string) =>
  openDialog({ className: "dialog-wide dialog-settings", label: "Settings", body: <Settings first={page} find={find} /> });
