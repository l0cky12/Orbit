import { useEffect, useState } from "react";
import { isWindows, shell, troubleOf, type AgentdState, type QuickLayout, type ShortcutState } from "../../native/bridge";
import { refreshStatus, setOpenAtLogin, useDesktopStatus } from "../../native/desktop";
import { copyDiagnostics, copyText } from "../../ui/actions";
import { openComputerUse } from "../../ui/computer-use";
import { followDebug } from "../../native/log";
import { toast } from "../../ui/overlay-state";
import { currentBot, useView, view } from "../../ui/session";
import { withTelemetry } from "../../ui/state";
import { Switch } from "../Switch";
import { openReport } from "./bug-report";
import { ComputerUseColor } from "./computer-use-color";
import { Fact, PickRow, Row, Section, setPref, ToggleRow, type Choice } from "./setting-rows";

const NOT_YET = "Not available yet";

const LAYOUT_CHOICES: readonly Choice<QuickLayout>[] = [
  { value: "palette", label: "Palette" },
  { value: "panel", label: "Side panel" },
  { value: "card", label: "Corner card" },
  { value: "strip", label: "Bottom strip" },
];

function shortcutNote(shortcut: ShortcutState | undefined) {
  switch (shortcut?.state) {
    case "bound":
      return shortcut.trigger ? `Set to ${shortcut.trigger}` : "Registered. Choose the keys in your desktop's settings.";
    case "unavailable":
      return shortcut.reason;
    case "asking":
      return "Asking the desktop";
    default:
      return undefined;
  }
}

function connection(agentd: AgentdState): [value: string, note?: string] {
  switch (agentd.state) {
    case "connected":
      return ["Connected", agentd.url];
    case "unavailable":
      return ["Not connected", agentd.reason];
    case "connecting":
      return ["Connecting"];
  }
}

function DebugMode() {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => void shell.debugLogging().then(setOn, () => setOn(null)), []);
  const label = "Debug mode";
  const toggle = async () => {
    const next = !on;
    setOn(next);
    try {
      await shell.setDebugLogging(next);
      followDebug(next);
    } catch (error) {
      setOn(!next);
      toast(`Debug mode was not changed: ${troubleOf(error)}`);
    }
  };
  return (
    <Row label={label} note="Keeps a more detailed log on this computer, up to 25 MB. Your messages, names and files are left out.">
      <Switch large on={on === true} disabled={on === null} label={label} data={{ "data-toggle": "debug" }} onToggle={() => void toggle()} />
    </Row>
  );
}

function Diagnostics() {
  const [collecting, setCollecting] = useState(false);
  const telemetry = useView((v) => v.prefs.telemetryId !== undefined);
  const copy = () => {
    setCollecting(true);
    void copyDiagnostics().finally(() => setCollecting(false));
  };
  const label = "Send crash and health reports";
  return (
    <Section title="Diagnostics">
      <DebugMode />
      <Row label="Report a bug" note="Describe what went wrong and save it in one file with the recent log.">
        <button className="pill is-quiet" data-action="report-bug" onClick={openReport}>Report a bug</button>
      </Row>
      <Row label="For a bug report" note="Keys, tokens and messages are left out. Read the text before you share it.">
        <button className="pill is-quiet" data-action="copy-diagnostics" disabled={collecting} onClick={copy}>Copy Redacted Diagnostics</button>
      </Row>
      <Row label={label} note="Off until you turn it on. This version saves your choice but sends nothing yet.">
        <Switch
          large on={telemetry} label={label} data={{ "data-toggle": "telemetry" }}
          onToggle={() => view.set({ prefs: withTelemetry(view.get().prefs, !telemetry) })}
        />
      </Row>
    </Section>
  );
}

export function DesktopSections() {
  const status = useDesktopStatus();
  const layout = useView((v) => v.prefs.quickLayout ?? "palette");
  const tray = useView((v) => v.prefs.tray);
  const [link, address] = connection(status?.agentd ?? { state: "connecting" });
  const atLogin = status?.openAtLogin ?? false;
  useEffect(() => {
    const refresh = () => void refreshStatus();
    refresh();
    addEventListener("focus", refresh);
    return () => removeEventListener("focus", refresh);
  }, []);
  const openQuickChat = () => {
    const bot = currentBot();
    if (bot) void shell.showQuickChat(bot.id);
  };
  return (
    <>
      <Section title="Quick Chat">
        <PickRow
          label="Layout" name="quickLayout" note="Changes the window and the tray menu" choices={LAYOUT_CHOICES} value={layout}
          onPick={(value) => setPref("quickLayout", value)}
        />
        <Row label="Try it">
          <button className="pill is-quiet" data-action="quick-chat" onClick={openQuickChat}>Open Quick Chat</button>
        </Row>
        <ToggleRow label="Keyboard shortcut" name="chatShortcut" note={shortcutNote(status?.shortcut)} />
        <ToggleRow label="Show in system tray" name="tray" note={tray && status && !status.trayShown ? "No bar with a tray was found" : undefined} />
        <Row label="Open at login" note={status?.openAtLogin === null ? "The login entry could not be read" : "Starts in the tray, or minimized when there is no tray"}>
          <Switch
            large on={atLogin} label="Open at login" data={{ "data-toggle": "login" }}
            onToggle={() => void setOpenAtLogin(!atLogin)}
          />
        </Row>
        <ToggleRow label="Start a voice chat when Quick Chat opens" name="voiceOnPoint" note={NOT_YET} />
      </Section>
      <Section title="Computer Use">
        <Row label="Control this computer" note={isWindows()
          ? "Type a task in chat first. Review each desktop action. Your model receives screenshots and open app titles."
          : "Choose a Chrome tab, an application window or the desktop. Your model receives screenshots and, for X11 desktop control, open app titles."}>
          <button className="pill is-quiet" onClick={() => void openComputerUse("setup")}>Open Computer Use</button>
        </Row>
        <ComputerUseColor />
      </Section>
      <Section title="Notifications">
        <ToggleRow
          label="Desktop notifications" name="notify"
          note={status ? (status.notifications ? `Shown by ${status.notifications}` : "No notification service was found") : undefined}
        />
        <ToggleRow label="Play a sound" name="sound" />
      </Section>
      {status?.hyprland && (
        <Section title="Hyprland">
          <Fact label="Version" value={status.hyprland.version ?? "Unknown"} />
          <Fact label="Monitor scale" value={status.hyprland.scales.join(", ") || "Unknown"} />
          <Row label="Example" note="Skydocked never changes your Hyprland configuration. Quick Chat works best as a floating, pinned window.">
            <button className="pill is-quiet" onClick={() => void copyText(status.hyprland?.example ?? "", "Copied example")}>Copy</button>
          </Row>
          <pre className="setting-example">{status.hyprland.example}</pre>
        </Section>
      )}
      <Diagnostics />
      <Section title="About this build">
        <Fact label="agentd" value={link} note={address} />
      </Section>
    </>
  );
}
