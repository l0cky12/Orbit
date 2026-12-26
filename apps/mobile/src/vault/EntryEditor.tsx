import { Stack } from 'expo-router';
import { useState } from 'react';
import { Alert, Linking, StyleSheet, Switch, View } from 'react-native';
import { problemText } from '../api/client';
import { useLeave } from '../ui/BackButton';
import { Button, IconButton } from '../ui/Button';
import { Card } from '../ui/Glass';
import { haptics } from '../ui/haptics';
import { Label } from '../ui/Label';
import { Screen } from '../ui/Screen';
import { space, useTheme } from '../ui/theme';
import type { Category, Entry, Preset } from './api';
import { addressSpecs, bodyOf, CATEGORIES, draftOf, FIELDS, isChanged, isComplete, newDraft, typed, valueIn, type FieldSpec } from './entries';
import { useVault } from './use-vault';
import { VaultField } from './VaultField';

const KEEP = 'Leave empty to keep the saved one';
const EDIT: Record<Category, string> = { api_key: 'Edit API key', login: 'Edit login', contact: 'Edit contact', card: 'Edit card' };

type Props = { entry: Entry | null; category: Category; preset: Preset | null };

export function EntryEditor({ entry, category, preset }: Props) {
  const vault = useVault();
  const { accentFill } = useTheme();
  const leave = useLeave('/vault');
  const [before] = useState(() => (entry ? draftOf(entry) : newDraft(category, preset)));
  const [draft, setDraft] = useState(before);
  const [isSaving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const isNew = entry === null;
  const added = preset ? `Add ${preset.label} key` : CATEGORIES.find(({ value }) => value === category)?.add;
  const title = isNew ? (added ?? '') : EDIT[category];
  const hasChanges = isChanged(draft, before);
  const hasTotp = entry?.category === 'login' && entry.hasTotp;
  const change = (part: Partial<typeof draft>) => setDraft((now) => ({ ...now, ...part }));

  const save = async () => {
    setSaving(true);
    setProblem(null);
    try {
      await (entry ? vault.change(entry.id, bodyOf(draft, false)) : vault.add(bodyOf(draft, true)));
      haptics.good();
      /* iOS offers to save a password that is still in a field when the field goes away. */
      setDraft(before);
      leave();
    } catch (error) {
      haptics.bad();
      setProblem(problemText(error));
      setSaving(false);
    }
  };
  const close = () => {
    if (isSaving) return;
    if (!hasChanges) return leave();
    Alert.alert('Discard your changes?', 'What you typed is not saved.', [
      { text: 'Keep editing', style: 'cancel' },
      {
        text: 'Discard',
        style: 'destructive',
        onPress: () => {
          setDraft(before);
          leave();
        },
      },
    ]);
  };
  const field = ({ key, label, placeholder, isSecret = false, isOptional, keyboard, hasCapitals }: FieldSpec) => {
    const isKept = isSecret && !isNew && (key !== 'totp' || hasTotp);
    return (
      <VaultField
        key={key}
        testID={`vault-${key}`}
        label={isOptional && !isKept ? `${label} (optional)` : label}
        isSecret={isSecret}
        placeholder={isKept ? KEEP : placeholder}
        value={valueIn(draft, key)}
        editable={!isSaving && !(key === 'totp' && draft.dropsTotp)}
        keyboardType={keyboard ?? 'default'}
        autoCapitalize={hasCapitals ? 'words' : 'none'}
        onChangeText={(text) => setDraft((now) => ({ ...now, values: { ...now.values, [key]: typed(key, text, valueIn(now, key)) } }))}
      />
    );
  };
  /* The heading says it once for all the lines of an address. */
  const addressField = (spec: FieldSpec) => field({ ...spec, isOptional: false });

  return (
    <Screen title={title} lead={<IconButton icon="chevron.left" label="Back" onPress={close} />}>
      <Stack.Screen options={{ gestureEnabled: !hasChanges && !isSaving }} />
      <Card style={styles.card}>
        {FIELDS[category].map(field)}
        {preset && <Button label={`Get a key from ${preset.label}`} icon="arrow.up.right" kind="soft" feel="tap" onPress={() => void Linking.openURL(preset.keysPage).catch(() => {})} />}
        {category === 'login' && (
          <Label variant="small" color="textSoft">
            The setup key is the text that a site shows under its QR code. With it, your Bots can type the 6-digit code when they sign in.
          </Label>
        )}
        {hasTotp && <Button label={draft.dropsTotp ? 'Keep the 2FA key' : 'Remove the 2FA key'} kind="soft" feel="tap" disabled={isSaving} onPress={() => change({ dropsTotp: !draft.dropsTotp, values: { ...draft.values, totp: '' } })} />}
        {category === 'card' && (
          <Label variant="small" color="textSoft">
            Orbit does not ask for the 3-digit security code.
          </Label>
        )}
      </Card>
      {category === 'contact' && (
        <>
          <Card style={styles.card}>
            <Label variant="heading">Shipping address (optional)</Label>
            {addressSpecs('shipping').map(addressField)}
          </Card>
          <Card style={styles.card}>
            <View style={styles.toggle}>
              <Label variant="strong" style={styles.grow}>
                Billing address is the same
              </Label>
              <Switch accessibilityLabel="Billing address is the same" trackColor={{ true: accentFill }} value={draft.isBillingSame} disabled={isSaving} onValueChange={(isBillingSame) => change({ isBillingSame })} />
            </View>
            {!draft.isBillingSame && addressSpecs('billing').map(addressField)}
          </Card>
        </>
      )}
      {problem !== null && (
        <Label variant="small" color="danger" accessibilityRole="alert">
          {problem}
        </Label>
      )}
      <Button label="Save" isBusy={isSaving} disabled={!isComplete(draft, isNew) || (!isNew && !hasChanges)} onPress={() => void save()} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.m },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: space.m },
  grow: { flex: 1 },
});
