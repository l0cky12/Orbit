import { useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { problemText } from '../api/client';
import { Button } from '../ui/Button';
import { Card } from '../ui/Glass';
import { haptics } from '../ui/haptics';
import { Icon, type IconName } from '../ui/Icon';
import { Label, type LabelProps } from '../ui/Label';
import { space, useTheme } from '../ui/theme';
import type { Category, Entry, KeyTest } from './api';
import { CodeRow } from './CodeRow';
import { addressText, detailOf, usedText } from './entries';
import { useVault } from './use-vault';

const ICONS: Record<Category, IconName> = { api_key: 'key', login: 'globe', contact: 'person.crop.circle', card: 'creditcard' };
const TONES: Record<KeyTest['result'], NonNullable<LabelProps['color']>> = { works: 'good', refused: 'danger', unknown: 'warn' };
const WEAK = 'This secret is too short or too common for Skydocked to hide if a tool prints it. A longer one is safer.';

function TestButton({ id, onTested }: { id: string; onTested: (test: KeyTest | null) => void }) {
  const vault = useVault();
  const [isBusy, setBusy] = useState(false);
  const test = async () => {
    setBusy(true);
    onTested(null);
    const answer = await vault.test(id).catch((error: unknown): KeyTest => ({ result: 'unknown', message: problemText(error) }));
    haptics[answer.result === 'works' ? 'good' : 'bad']();
    onTested(answer);
    setBusy(false);
  };
  return <Button label="Test key" kind="soft" feel="tap" isBusy={isBusy} onPress={() => void test()} style={styles.action} />;
}

type Props = { entry: Entry; providers: ReadonlyMap<string, string>; onEdit: () => void; onRemoved: () => void };

export function EntryCard({ entry, providers, onEdit, onRemoved }: Props) {
  const theme = useTheme();
  const vault = useVault();
  const [tested, setTested] = useState<KeyTest | null>(null);
  const [hasCode, setCode] = useState(false);
  const [isRemoving, setRemoving] = useState(false);
  const { id, title, category } = entry;
  const detail = detailOf(entry, providers);

  const remove = async () => {
    setRemoving(true);
    try {
      await vault.remove(id);
      haptics.good();
      onRemoved();
    } catch (error) {
      haptics.bad();
      Alert.alert('Could not delete it', problemText(error));
      setRemoving(false);
    }
  };
  const confirmRemove = () => {
    haptics.attention();
    Alert.alert(`Delete ${title}?`, 'Your Bots can no longer use it. You cannot undo this.', [
      { text: 'Keep', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void remove() },
    ]);
  };

  return (
    <Card style={styles.card}>
      <View style={styles.head}>
        <View style={[styles.icon, { backgroundColor: theme.key }]}>
          <Icon name={ICONS[category]} size={17} color={theme.text} />
        </View>
        <View style={styles.words}>
          <Label variant="strong" numberOfLines={2}>
            {title}
          </Label>
          {detail !== '' && (
            <Label variant="small" color="textSoft" numberOfLines={2}>
              {detail}
            </Label>
          )}
          {category === 'contact' && entry.shipping && (
            <Label variant="small" color="textSoft">
              {addressText(entry.shipping)}
            </Label>
          )}
          <Label variant="small" color="textFaint" numberOfLines={1}>
            {usedText(entry)}
          </Label>
        </View>
      </View>
      {entry.isWeak && (
        <Label variant="small" color="warn">
          {WEAK}
        </Label>
      )}
      {hasCode && <CodeRow id={id} />}
      {tested && (
        <Label variant="small" color={TONES[tested.result]} accessibilityLiveRegion="polite">
          {tested.message}
        </Label>
      )}
      <View style={styles.actions}>
        {category === 'api_key' && entry.provider !== null && <TestButton id={id} onTested={setTested} />}
        {category === 'login' && entry.hasTotp && <Button label={hasCode ? 'Hide code' : '2FA code'} kind="soft" feel="tap" onPress={() => setCode(!hasCode)} style={styles.action} />}
        <Button label="Edit" kind="soft" feel="tap" disabled={isRemoving} onPress={onEdit} style={styles.action} />
        <Button label="Delete" kind="danger" feel="tap" isBusy={isRemoving} onPress={confirmRemove} style={styles.action} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.m },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: space.m },
  icon: { width: 36, height: 36, borderRadius: 12, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center' },
  words: { flex: 1, gap: 2 },
  actions: { flexDirection: 'row', gap: space.s },
  action: { flex: 1, minHeight: 44, paddingHorizontal: space.s },
});
