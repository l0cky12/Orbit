import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { problemText } from '../../api/client';
import { BackButton, useLeave } from '../../ui/BackButton';
import { Button } from '../../ui/Button';
import { Capped } from '../../ui/Capped';
import { Card } from '../../ui/Glass';
import { haptics } from '../../ui/haptics';
import { Icon } from '../../ui/Icon';
import { Label } from '../../ui/Label';
import { Chip } from '../../ui/Row';
import { Screen } from '../../ui/Screen';
import { space, TOUCH, useTheme } from '../../ui/theme';
import type { ImportRow, Preview, Saved } from '../../vault/api';
import { chooseText, MAX_IMPORT_MB } from '../../vault/device';
import { canSave, importSummary, savedText, SOURCES } from '../../vault/entries';
import { useVault } from '../../vault/use-vault';

const ROWS = 100;
const STATES = { new: ['New', 'good'], changed: ['Changed', 'warn'], duplicate: ['Saved', 'quiet'], skipped: ['Skipped', 'quiet'] } as const;

function PreviewRow({ row, isPicked, isBusy, onPick }: { row: ImportRow; isPicked: boolean; isBusy: boolean; onPick: () => void }) {
  const theme = useTheme();
  const isOpen = canSave(row) && !isBusy;
  const [state, tone] = STATES[row.status];
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: isPicked, disabled: !isOpen }}
      accessibilityLabel={[row.title, row.detail, state, row.note].filter(Boolean).join(', ')}
      disabled={!isOpen}
      onPress={() => {
        haptics.tap();
        onPick();
      }}
      style={[styles.row, !isOpen && styles.closed]}
    >
      <Icon name={isPicked ? 'checkmark.circle.fill' : isOpen ? 'circle' : 'minus.circle'} size={22} color={isPicked ? theme.accent : theme.textFaint} />
      <View style={styles.words}>
        <Label variant="strong" numberOfLines={1}>
          {row.title}
        </Label>
        {(row.detail || row.note) !== '' && (
          <Label variant="small" color="textSoft" numberOfLines={2}>
            {[row.detail, row.note].filter(Boolean).join(' · ')}
          </Label>
        )}
      </View>
      <View>
        <Chip text={state} tone={tone} />
      </View>
    </Pressable>
  );
}

type Chosen = { text: string; preview: Preview };

export default function ImportScreen() {
  const vault = useVault();
  const leave = useLeave('/vault');
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);

  const work = async (run: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try {
      await run();
    } catch (error) {
      haptics.bad();
      setProblem(problemText(error));
    } finally {
      setBusy(false);
    }
  };
  const show = async (text: string) => {
    const preview = await vault.preview(text);
    setChosen({ text, preview });
    setPicked(new Set(preview.rows.filter(({ isSuggested }) => isSuggested).map(({ index }) => index)));
  };
  const paste = () =>
    work(async () => {
      const text = await Clipboard.getStringAsync();
      if (text.trim() === '') return setProblem('There is no text to paste. Copy the text of the file first.');
      await show(text);
    });
  const choose = () =>
    work(async () => {
      const file = await chooseText(MAX_IMPORT_MB);
      if (!file) return;
      if ('problem' in file) return setProblem(`${file.name}: ${file.problem}`);
      await show(file.text);
    });
  const save = ({ text, preview: { rows } }: Chosen) =>
    work(async () => {
      const replace = rows.filter(({ index, status }) => status === 'changed' && picked.has(index)).map(({ index }) => index);
      const answer = await vault.import(text, [...picked], replace);
      haptics.good();
      setChosen(null);
      setSaved(answer);
    });
  const toggle = (index: number) =>
    setPicked((now) => {
      const next = new Set(now);
      if (!next.delete(index)) next.add(index);
      return next;
    });

  const trouble = problem !== null && (
    <Label variant="small" color="danger" accessibilityRole="alert">
      {problem}
    </Label>
  );
  const open = chosen?.preview.rows.filter(canSave) ?? [];
  const hasAll = open.every(({ index }) => picked.has(index));

  return (
    <Screen title="Import" lead={<BackButton fallback="/vault" />}>
      {saved ? (
        <Card style={styles.card}>
          <Label variant="heading">Import finished</Label>
          <Label color="textSoft">{savedText(saved)}</Label>
          <Label variant="small" color="textSoft">
            The file you imported still has your secrets in plain text. Delete it now.
          </Label>
          <Button label="Done" onPress={leave} />
        </Card>
      ) : chosen ? (
        <>
          <Card style={styles.card}>
            <Label variant="heading">{SOURCES[chosen.preview.source]}</Label>
            <Label variant="small" color="textSoft">
              {importSummary(chosen.preview.rows)}
            </Label>
            {open.length > 1 && <Button label={hasAll ? 'Select none' : 'Select all'} kind="soft" feel="tap" disabled={isBusy} onPress={() => setPicked(new Set(hasAll ? [] : open.map(({ index }) => index)))} style={styles.small} />}
            <Capped items={chosen.preview.rows} step={ROWS}>
              {(shown) => shown.map((row) => <PreviewRow key={row.index} row={row} isBusy={isBusy} isPicked={picked.has(row.index)} onPick={() => toggle(row.index)} />)}
            </Capped>
          </Card>
          {trouble}
          <Button label={picked.size > 0 ? `Save ${picked.size}` : 'Nothing selected'} isBusy={isBusy} disabled={picked.size === 0} onPress={() => void save(chosen)} />
          <Button label="Cancel" kind="soft" feel="tap" disabled={isBusy} onPress={() => setChosen(null)} />
        </>
      ) : (
        <Card style={styles.card}>
          <Label color="textSoft">Bring in a .env file, or the CSV file that 1Password, Bitwarden or Chrome exports. You see what is in it before anything is saved, and secrets stay hidden.</Label>
          {trouble}
          <Button label="Choose file" icon="folder" isBusy={isBusy} onPress={() => void choose()} />
          <Button label="Paste copied text" icon="doc.on.clipboard" kind="soft" disabled={isBusy} onPress={() => void paste()} />
        </Card>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.m },
  small: { minHeight: 44 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.m, minHeight: TOUCH, paddingVertical: space.xs },
  closed: { opacity: 0.6 },
  words: { flex: 1, gap: 2 },
});
