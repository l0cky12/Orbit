import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { Memory } from '../api/schema';
import { useClient } from '../state/app';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';
import { haptics } from '../ui/haptics';
import { Label } from '../ui/Label';
import { Sheet } from '../ui/Sheet';
import { space, TOUCH } from '../ui/theme';
import { CATEGORIES, CATEGORY_NAMES, canSave, draftOf, editMemory, saveProblem, type Category, type Edited } from './edit';

export function CategoryPicker<T extends Category | null>({ options, value, onPick }: { options: readonly { value: T; label: string }[]; value: T; onPick: (value: T) => void }) {
  return (
    <View style={styles.picker}>
      {options.map((option) => (
        <Button key={option.value ?? 'all'} label={option.label} kind={option.value === value ? 'solid' : 'soft'} feel="tap" style={styles.option} onPress={() => onPick(option.value)} />
      ))}
    </View>
  );
}

const KINDS = CATEGORIES.map((category) => ({ value: category, label: CATEGORY_NAMES[category] }));

type OnSaved = (before: Memory, edited: Edited) => void;

function EditForm({ memory, onSaved }: { memory: Memory; onSaved: OnSaved }) {
  const client = useClient();
  const [draft, setDraft] = useState(() => draftOf(memory));
  const [state, setState] = useState<'idle' | 'busy' | { problem: string }>('idle');
  const { category } = draft;

  const save = async () => {
    setState('busy');
    try {
      onSaved(memory, await editMemory(client, memory, draft));
    } catch (error) {
      haptics.bad();
      setState({ problem: saveProblem(error) });
    }
  };

  return (
    <>
      <Field label="Memory" value={draft.text} onChangeText={(text) => setDraft({ ...draft, text })} multiline maxLength={500} />
      <Field label="About (optional)" placeholder="Work, Sam, the garden" value={draft.subject} onChangeText={(subject) => setDraft({ ...draft, subject })} maxLength={80} />
      {category && (
        <View style={styles.kind}>
          <Label variant="small" color="textSoft">
            Kind
          </Label>
          <CategoryPicker options={KINDS} value={category} onPick={(picked) => setDraft({ ...draft, category: picked })} />
        </View>
      )}
      <Button label="Save" icon="checkmark" disabled={!canSave(memory, draft)} isBusy={state === 'busy'} onPress={() => void save()} />
      {typeof state === 'object' && (
        <Label variant="small" color="danger">
          {state.problem}
        </Label>
      )}
    </>
  );
}

export function MemoryEditor({ memory, onClose, onSaved }: { memory: Memory | null; onClose: () => void; onSaved: OnSaved }) {
  // The form stays on screen while the sheet slides away, and each opening starts from a fresh draft.
  const [form, setForm] = useState<{ memory: Memory; openCount: number; isOpen: boolean } | null>(null);
  if (memory && (!form?.isOpen || form.memory !== memory)) setForm({ memory, openCount: (form?.openCount ?? 0) + 1, isOpen: true });
  if (!memory && form?.isOpen) setForm({ ...form, isOpen: false });
  return (
    <Sheet title="Edit memory" isOpen={memory !== null} onClose={onClose}>
      {form && <EditForm key={form.openCount} memory={form.memory} onSaved={onSaved} />}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  picker: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s },
  option: { minHeight: TOUCH, paddingHorizontal: space.l },
  kind: { gap: 6 },
});
