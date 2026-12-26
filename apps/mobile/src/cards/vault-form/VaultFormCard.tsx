import { useRef, useState } from 'react';
import { Pressable, StyleSheet, View, type TextInputProps } from 'react-native';
import { problemText } from '../../api/client';
import { useClient } from '../../state/app';
import type { Approval } from '../../state/transcript';
import { Button } from '../../ui/Button';
import { Field } from '../../ui/Field';
import { Card } from '../../ui/Glass';
import { haptics } from '../../ui/haptics';
import { Icon } from '../../ui/Icon';
import { Label } from '../../ui/Label';
import { space, TOUCH, useTheme } from '../../ui/theme';
import { isFilledIn, type VaultField, type VaultForm, type VaultRequest } from './form';

const KEYBOARDS: Readonly<Record<VaultField['kind'], Pick<TextInputProps, 'keyboardType' | 'textContentType'>>> = {
  secret: { textContentType: 'password' },
  username: { textContentType: 'username' },
  email: { keyboardType: 'email-address', textContentType: 'username' },
  url: { keyboardType: 'url', textContentType: 'URL' },
  text: { textContentType: 'none' },
};

function VaultInput({ field: { name, label, kind, optional }, value, isDisabled, onChange }: { field: VaultField; value: string; isDisabled: boolean; onChange: (text: string) => void }) {
  const [isShown, setShown] = useState(false);
  const isSecret = kind === 'secret';
  return (
    <View style={styles.row}>
      <View style={styles.grow}>
        <Field
          testID={`vault-${name}`}
          label={optional ? `${label} (optional)` : label}
          value={value}
          onChangeText={onChange}
          editable={!isDisabled}
          secureTextEntry={isSecret && !isShown}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          {...KEYBOARDS[kind]}
        />
      </View>
      {isSecret && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${isShown ? 'Hide' : 'Show'} ${label}`}
          onPress={() => {
            haptics.tap();
            setShown(!isShown);
          }}
          style={styles.reveal}
        >
          <Label variant="small" color="textSoft">
            {isShown ? 'Hide' : 'Show'}
          </Label>
        </Pressable>
      )}
    </View>
  );
}

export function VaultFormCard({ callId, request: { sessionId, form } }: { callId: string; request: VaultRequest }) {
  const client = useClient();
  const theme = useTheme();
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const [isBusy, setBusy] = useState(false);
  const isAnswering = useRef(false);
  const [problem, setProblem] = useState<string | null>(null);

  const answer = async (given: typeof values | null) => {
    if (isAnswering.current) return;
    isAnswering.current = true;
    setBusy(true);
    const trouble = await client.answerVaultForm(sessionId, callId, given).then(() => null, problemText);
    setProblem(trouble);
    /* iOS offers to save a password that is still in a field when the field goes away, so a finished form is empty. */
    if (trouble === null) return setValues({});
    setBusy(false);
    isAnswering.current = false;
  };

  return (
    <Card style={[styles.card, { borderColor: theme.accent }]}>
      <View style={styles.head}>
        <Icon name="lock.shield" size={18} color={theme.accent} />
        <Label variant="strong" style={styles.grow}>
          {form.title}
        </Label>
      </View>
      {form.reason !== '' && (
        <Label variant="small" color="textSoft">
          {form.reason}
        </Label>
      )}
      {form.fields.map((field) => (
        <VaultInput key={field.name} field={field} value={values[field.name] ?? ''} isDisabled={isBusy} onChange={(text) => setValues((before) => ({ ...before, [field.name]: text }))} />
      ))}
      <Label variant="small" color="textSoft">
        {`${form.replace ? 'Replaces' : 'Will be saved as'} ${form.name} in the Vault on your computer. The Bot never sees ${form.fields.some(({ kind }) => kind !== 'secret') ? 'a masked field' : 'the value'}.`}
      </Label>
      {problem !== null && (
        <Label variant="small" color="danger" accessibilityLiveRegion="polite">
          {problem}
        </Label>
      )}
      <View style={styles.choices}>
        <Button label="Cancel" kind="soft" disabled={isBusy} onPress={() => void answer(null)} style={styles.choice} />
        <Button label="Save to Vault" isBusy={isBusy} disabled={!isBusy && !isFilledIn(form, values)} onPress={() => void answer(values)} style={styles.choice} />
      </View>
    </Card>
  );
}

const OUTCOMES: Readonly<Record<Exclude<Approval, 'waiting'>, string>> = { allowed: 'Saved to Vault', denied: 'Dismissed, nothing was saved', stopped: 'Closed, nothing was saved' };

export function VaultFormDone({ form, outcome }: { form: VaultForm; outcome: keyof typeof OUTCOMES }) {
  const theme = useTheme();
  const isSaved = outcome === 'allowed';
  return (
    <Card style={styles.done}>
      <Icon name={isSaved ? 'checkmark.shield.fill' : 'xmark.shield'} size={18} color={isSaved ? theme.good : theme.textSoft} />
      <View style={styles.grow}>
        <Label variant="small" color="textSoft">
          {OUTCOMES[outcome]}
        </Label>
        <Label variant="strong">{form.name}</Label>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.m, borderWidth: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.s },
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: space.s },
  grow: { flex: 1 },
  reveal: { minWidth: TOUCH, minHeight: TOUCH + 4, alignItems: 'center', justifyContent: 'center' },
  choices: { flexDirection: 'row', gap: space.m },
  choice: { flex: 1, paddingHorizontal: space.m },
  done: { flexDirection: 'row', alignItems: 'center', gap: space.m },
});
