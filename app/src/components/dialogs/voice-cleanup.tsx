import { useEffect } from "react";
import { brandOf, enabledOf, keyOf, modelsOf, shortNameOf } from "../../core/providers/catalog";
import type { ModelChoice } from "../../core/providers/types";
import { firstCleanup, MAX_CUE, MAX_INSTRUCTIONS, type Cleanup } from "../../core/voice/cleanup";
import { isNative } from "../../native/bridge";
import { providers, useDisabledModels, useProviders } from "../../ui/models";
import { useView, view } from "../../ui/session";
import { Switch } from "../Switch";
import { Field } from "./form";
import { PickRow, Row, Section, setPref, type Choice } from "./setting-rows";
import "./voice-extras.css";

const INSTRUCTION_CHOICES: readonly Choice<Cleanup["instructions"]>[] = [
  { value: "builtin", label: "Built-in" },
  { value: "custom", label: "Your own" },
];
const NOTE = "Sends the transcript, your dictionary and the nearby draft text to the cleanup model. The audio is never sent.";
const SAME_AS_CHAT = "";

const change = (patch: Partial<Cleanup>) => setPref("cleanup", { ...firstCleanup, ...view.get().prefs.cleanup, ...patch });

function pickModel(model: ModelChoice | undefined) {
  const { model: _, ...cleanup } = view.get().prefs.cleanup ?? firstCleanup;
  setPref("cleanup", { ...cleanup, ...(model && { model }) });
}

function ModelRow({ model }: { model: ModelChoice | undefined }) {
  const { overview } = useProviders();
  const disabled = useDisabledModels();
  useEffect(() => void providers.load(), []);
  const listed = overview ? enabledOf(modelsOf(overview), disabled) : [];
  const found = listed.flatMap(({ key, name, selection }) => (selection ? [{ key, choice: { ...selection, name } }] : []));
  const chosen = model && { key: keyOf(model.provider, model.model), choice: model };
  const models = chosen && !found.some(({ key }) => key === chosen.key) ? [chosen, ...found] : found;
  const choices = models.map(({ key, choice }) => ({ value: key, label: `${shortNameOf(choice.name)}, ${brandOf(choice.provider)?.name ?? choice.provider}` }));
  return (
    <PickRow
      label="Cleanup model" name="cleanup-model" note="A small, fast model is enough."
      choices={[{ value: SAME_AS_CHAT, label: "Same as the chat" }, ...choices]} value={chosen?.key ?? SAME_AS_CHAT}
      onPick={(picked) => pickModel(models.find(({ key }) => key === picked)?.choice)}
    />
  );
}

export function CleanupSettings() {
  const cleanup = useView((v) => v.prefs.cleanup ?? firstCleanup);
  return (
    <Section title="Transcript cleanup">
      <Row label="Clean up transcripts" note={isNative ? NOTE : `${NOTE} It needs the desktop app.`}>
        <Switch large on={cleanup.on} label="Clean up transcripts" data={{ "data-toggle": "cleanup" }} onToggle={() => change({ on: !cleanup.on })} />
      </Row>
      {cleanup.on && (
        <>
          <PickRow
            label="Instructions" name="cleanup-instructions" choices={INSTRUCTION_CHOICES} value={cleanup.instructions}
            note={cleanup.instructions === "builtin" ? "Fixes punctuation, numbers, lists and spoken corrections." : "Spoken corrections still work. An empty text uses the built-in instructions."}
            onPick={(instructions) => change({ instructions })}
          />
          {cleanup.instructions === "custom" && (
            <div className="voice-fields">
              <label className="field">
                <span>Your instructions</span>
                <textarea
                  name="cleanup-custom" rows={4} maxLength={MAX_INSTRUCTIONS} defaultValue={cleanup.custom}
                  placeholder="Keep it casual. Use British spelling." onChange={({ target }) => change({ custom: target.value })}
                />
              </label>
            </div>
          )}
          <ModelRow model={cleanup.model} />
          <Row label="Correction cue" note='"Monday, scratch that, Tuesday" becomes "Tuesday". Separate several cues with commas.'>
            <Field
              label="" aria-label="Correction cue" name="cleanup-cue" maxLength={MAX_CUE} defaultValue={cleanup.cue}
              placeholder="scratch that, sorry" onChange={({ target }) => change({ cue: target.value })}
            />
          </Row>
        </>
      )}
    </Section>
  );
}
