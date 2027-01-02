import { useState } from 'react';
import { StyleSheet } from 'react-native';
import { problemText } from '../api/client';
import { Button } from '../ui/Button';
import { Card } from '../ui/Glass';
import { haptics } from '../ui/haptics';
import { Label } from '../ui/Label';
import { space } from '../ui/theme';
import { MIN_PASSPHRASE, passphraseHint } from './entries';
import { VaultField } from './VaultField';

type Props = { isNew: boolean; unlock: (passphrase: string) => Promise<void>; onUnlocked: () => void };

export function UnlockCard({ isNew, unlock, onUnlocked }: Props) {
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const hint = isNew ? passphraseHint(first, second) : null;

  const open = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await unlock(first);
      haptics.good();
      onUnlocked();
    } catch (error) {
      haptics.bad();
      setProblem(problemText(error));
      setBusy(false);
    }
  };

  return (
    <Card style={styles.card}>
      <Label variant="heading">{isNew ? 'Create your Home Vault' : 'Unlock your Home Vault'}</Label>
      <Label color="textSoft">
        {isNew ? 'Choose a passphrase. It encrypts everything you save here. If you forget it, nobody can open the Vault.' : 'Type your Vault passphrase. It is not the password of your account. The Vault locks again after 15 minutes.'}
      </Label>
      <VaultField testID="vault-passphrase" label="Vault passphrase" isSecret value={first} onChangeText={setFirst} editable={!isBusy} />
      {isNew && <VaultField testID="vault-passphrase-again" label="Passphrase again" isSecret value={second} onChangeText={setSecond} editable={!isBusy} />}
      {(hint ?? problem) !== null && <Label variant="small" color="danger">{hint ?? problem}</Label>}
      <Button label={isNew ? 'Create Vault' : 'Unlock'} icon="lock.shield" isBusy={isBusy} disabled={first.length < MIN_PASSPHRASE || (isNew && first !== second)} onPress={() => void open()} />
    </Card>
  );
}

const styles = StyleSheet.create({ card: { gap: space.m } });
