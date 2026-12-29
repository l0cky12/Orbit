import { useEffect } from "react";
import { useStore } from "../../../lib/store";
import { troubleOf } from "../../../native/bridge";
import type { RoutineSuggestions } from "../../../native/routine-suggestions";
import { toast } from "../../../ui/overlay-state";
import { Switch } from "../../Switch";
import { Row, Section } from "../../dialogs/setting-rows";

const LABEL = "Suggest routines";

export function RoutineSuggestionSettings({ suggestions }: { suggestions: RoutineSuggestions }) {
  const { settings, settingsError, changing } = useStore(suggestions.store, (state) => state);
  useEffect(() => { void suggestions.refresh(); }, [suggestions]);
  if (settings === null) return null;
  return (
    <Section title="Routines">
      <Row
        label={LABEL}
        note="Suggest schedules for repeated private reminders, open Google Tasks and today’s Google Calendar. Skydocked keeps times, source and a fingerprint of matching reminders for up to 21 days where your Bots run. This setting doesn’t copy messages or send anything to Google."
      >
        <Switch
          large
          on={settings?.enabled ?? false}
          label={LABEL}
          type="button"
          disabled={!settings || changing}
          onToggle={() => { if (settings) void suggestions.changeSettings(!settings.enabled); }}
        />
      </Row>
      {settings && (
        <Row label="Dismissed routine suggestions" note="Clear your dismissal history.">
          <button className="pill is-quiet" disabled={changing} onClick={async () => {
            if (await suggestions.changeSettings(settings.enabled, true)) toast("Dismissal history cleared.");
          }}>
            Reset dismissals
          </button>
        </Row>
      )}
      {settingsError !== null && (
        <div className="setting-row" role="alert">{troubleOf(settingsError)}</div>
      )}
    </Section>
  );
}
