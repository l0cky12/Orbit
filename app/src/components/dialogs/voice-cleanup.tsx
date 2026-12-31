import { useEffect } from "react";
import { brandOf, currentOf, EFFORT_NAMES, modelsOf, shortNameOf, type Model } from "../../core/providers/catalog";
import type { Effort, ModelChoice } from "../../core/providers/types";
import { firstCleanup, MAX_CUE, MAX_INSTRUCTIONS, type Cleanup } from "../../core/voice/cleanup";
import { isNative } from "../../native/bridge";
import { providers, useProviders } from "../../ui/models";
import { useView, view } from "../../ui/session";
import { closeMenus, openMenu } from "../../ui/overlay-state";
import { Icon } from "../Icon";
import { BrandLogo } from "../models/BrandLogo";
import { ModelPicker } from "../models/ModelPicker";
import { Switch } from "../Switch";
import { Field } from "./form";
import { PickButton, PickRow, Row, Section, setPref, type Choice } from "./setting-rows";
import "./voice-extras.css";

const INSTRUCTION_CHOICES: readonly Choice<Cleanup["instructions"]>[] = [
  { value: "builtin", label: "Built-in" },
  { value: "custom", label: "Your own" },
];
const NOTE = "Sends the transcript and the nearby draft text to the cleanup model. The audio is never sent.";

const change = (patch: Partial<Cleanup>) => setPref("cleanup", { ...firstCleanup, ...view.get().prefs.cleanup, ...patch });

function pickModel(model: ModelChoice | undefined) {
  const { model: _, ...cleanup } = view.get().prefs.cleanup ?? firstCleanup;
  setPref("cleanup", { ...cleanup, ...(model && { model }) });
}

function ModelRow({ model }: { model: ModelChoice | undefined }) {
  const { overview } = useProviders();
  useEffect(() => void providers.load(), []);
  const current = model && currentOf(model, overview);
  const listed = overview && modelsOf(overview).find(({ key }) => key === current?.key);
  const brand = model && brandOf(model.provider, overview);
  const api = brand?.cli && brand.id === model?.provider;
  const name = current ? shortNameOf(current.name) + (api ? " · API" : "") : "Same as the chat";
  const onPick = (next: Model | undefined) => {
    closeMenus({ restoreFocus: true });
    if (!next?.selection) return pickModel(undefined);
    if (next.key === current?.key) return;
    const account = model?.provider === next.provider && model.account;
    pickModel({ ...next.selection, name: next.name, ...(account && { account }) });
  };
  const levels = listed?.efforts ?? [];
  const effort = model?.effort && levels.includes(model.effort) ? model.effort : null;
  return (
    <Row label="Cleanup model" note="A smaller model or lower effort can speed up dictation.">
      <div className="cleanup-picks">
        <button
          className="select" data-pick="cleanup-model" aria-haspopup="dialog"
          aria-label={model ? `Cleanup model: ${name}, ${brand?.name ?? model.provider}` : "Cleanup model: Same as the chat"}
          onClick={({ currentTarget }) => openMenu(currentTarget, [{ body: <ModelPicker cleanup={{ choice: model, onPick }} /> }], {
            side: "end", className: "picker-menu cleanup-picker", dialogLabel: "Choose a cleanup model",
          })}
        >
          {model && <BrandLogo provider={model.provider} />}
          <span>{name}</span>
          <Icon name="chevronDown" size={13} />
        </button>
        {model && levels.length > 0 && (
          <PickButton<Effort | null>
            label="Cleanup effort" name="cleanup-effort" value={effort}
            choices={[{ value: null, label: "Default" }, ...levels.map((value) => ({ value, label: EFFORT_NAMES[value] }))]}
            onPick={(value) => {
              const { effort: _, ...choice } = model;
              pickModel({ ...choice, ...(value && { effort: value }) });
            }}
          />
        )}
      </div>
    </Row>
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
