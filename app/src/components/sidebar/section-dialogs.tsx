import type { Entry } from "../../core/arrangement";
import { addSection, deleteSection, renameSection } from "../../ui/arrange";
import { openDialog } from "../../ui/overlay-state";
import { ask, Field, SubmitForm, textIn } from "../dialogs/form";

const NAME_LIMIT = 30;

function NameForm({ confirm, name, save }: { confirm: string; name?: string; save: (name: string) => void }) {
  return (
    <SubmitForm
      confirm={confirm} busyLabel={confirm} troubleClass="form-trouble"
      submit={async (form) => {
        const typed = textIn(form, "name").trim();
        if (typed) save(typed);
      }}
    >
      <Field label="Name" name="name" defaultValue={name} maxLength={NAME_LIMIT} required autoFocus />
    </SubmitForm>
  );
}

export const askNewSection = (entry?: Entry) =>
  openDialog({ className: "dialog-small", title: "New section", body: <NameForm confirm="Create" save={(name) => addSection(name, entry)} /> });

export const askSectionName = (section: string) =>
  openDialog({ className: "dialog-small", title: "Rename section", body: <NameForm confirm="Save" name={section} save={(name) => renameSection(section, name)} /> });

export const confirmDeleteSection = (section: string) =>
  ask({
    title: `Delete ${section}?`,
    text: "Its Bots and rooms move to Ungrouped. Nothing in them is deleted.",
    confirm: "Delete",
    danger: true,
    onSubmit: () => deleteSection(section),
  });
