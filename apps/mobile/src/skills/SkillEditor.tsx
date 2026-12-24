import { useState } from 'react';
import { Alert, StyleSheet } from 'react-native';
import { problemText } from '../api/client';
import type { Skill } from '../api/schema';
import { draftOf, folderOf, isChanged, isComplete, saveDraft, type Draft } from '../lib/skills';
import { useClient } from '../state/app';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';
import { haptics } from '../ui/haptics';
import { Label } from '../ui/Label';
import { Sheet } from '../ui/Sheet';

type Props = { skill: Skill | null; onClose: () => void; onSaved: (skill: Skill) => void };

/** Show it only while it is needed, so that each time starts with the saved text. */
export function SkillEditor({ skill, onClose, onSaved }: Props) {
  const client = useClient();
  const [draft, setDraft] = useState(() => draftOf(skill));
  const [isSaving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const change = (part: Partial<Draft>) => setDraft((before) => ({ ...before, ...part }));
  const hasChanges = isChanged(draft, skill);

  const save = async () => {
    setSaving(true);
    setProblem(null);
    try {
      const saved = await saveDraft(client, draft, skill);
      haptics.good();
      onSaved(saved);
    } catch (error) {
      haptics.bad();
      setProblem(problemText(error));
      setSaving(false);
    }
  };
  const close = () => {
    if (isSaving) return;
    if (!hasChanges) return onClose();
    Alert.alert('Discard your changes?', 'What you typed is not saved.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: onClose },
    ]);
  };

  return (
    <Sheet title={skill ? 'Edit skill' : 'New skill'} isOpen onClose={close} canSwipeAway={!hasChanges && !isSaving}>
      <Field testID="skill-name" label="Name" placeholder="Weekly report" value={draft.name} onChangeText={(name) => change({ name })} editable={!isSaving} maxLength={80} />
      {!skill && (
        <Field
          testID="skill-folder"
          label="Folder on the computer"
          placeholder="weekly-report"
          value={folderOf(draft)}
          onChangeText={(folder) => change({ folder })}
          editable={!isSaving}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={64}
        />
      )}
      <Field
        testID="skill-description"
        label="When to use it"
        placeholder="Use this to write the report for Friday."
        value={draft.description}
        onChangeText={(description) => change({ description })}
        editable={!isSaving}
        multiline
        maxLength={1_024}
      />
      <Field
        testID="skill-instructions"
        label="Instructions, in Markdown"
        value={draft.instructions}
        onChangeText={(instructions) => change({ instructions })}
        editable={!isSaving}
        multiline
        style={styles.instructions}
      />
      {problem && (
        <Label variant="small" color="danger" accessibilityRole="alert">
          {problem}
        </Label>
      )}
      <Button label="Save skill" disabled={!hasChanges || !isComplete(draft)} isBusy={isSaving} onPress={() => void save()} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  /* A fixed height keeps the cursor above the keyboard in a long text. */
  instructions: { height: 280, textAlignVertical: 'top' },
});
