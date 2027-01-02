import { useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { RULE_LISTS, withRule, type Permissions, type RuleList } from '../../settings/permissions';
import { usePermissions } from '../../settings/use-permissions';
import { BackButton } from '../../ui/BackButton';
import { Button } from '../../ui/Button';
import { Choices, type Choice } from '../../ui/Choices';
import { Fact } from '../../ui/Fact';
import { Field } from '../../ui/Field';
import { Card } from '../../ui/Glass';
import { Label } from '../../ui/Label';
import { Row } from '../../ui/Row';
import { Screen, Trouble } from '../../ui/Screen';
import { Sheet } from '../../ui/Sheet';
import { space } from '../../ui/theme';

const MODES: readonly Choice<Permissions['mode']>[] = [
  { value: 'auto', label: 'Auto-review' },
  { value: 'run', label: 'Run everything' },
];
const MAX_RULES = 100;
type Edit = { list: RuleList; old: string | null; text: string };

export default function PermissionSettings() {
  const { resource, isBusy, change } = usePermissions();
  const { data, error, reload } = resource;
  const [edit, setEdit] = useState<Edit | null>(null);
  const settings = data?.settings;
  const isLocked = isBusy || !data?.canEdit;

  const pickMode = (mode: Permissions['mode']) => {
    if (mode === settings?.mode) return;
    if (mode === 'auto') return void change(() => ({ mode }));
    Alert.alert('Run everything?', 'Your bots will act without a review. Events from outside can start actions too. Ask first and Never allow still apply.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Run everything', style: 'destructive', onPress: () => void change(() => ({ mode })) },
    ]);
  };
  const save = async (next: string | null) => {
    if (!edit) return;
    const { list, old } = edit;
    if (await change((current) => ({ [list]: withRule(current[list], old, next) }))) setEdit(null);
  };
  const { reviewer } = settings ?? {};

  return (
    <Screen title="Permissions" resource={resource} lead={<BackButton fallback="/settings" />}>
      {error ? <Trouble error={error} onRetry={() => void reload()} /> : null}
      {!data && !error && <Label color="textSoft">Loading permissions…</Label>}
      {data && !data.canEdit && <Label color="textSoft">Only the server owner can change these settings. To allow changes from signed-in devices, turn on SKYDOCKED_PRIVATE_HOME_PERMISSIONS on the Home server.</Label>}
      {settings && (
        <>
          <Card style={styles.card}>
            <Label variant="heading">Review mode</Label>
            <Choices options={MODES} chosen={[settings.mode]} disabled={isLocked} onPick={pickMode} />
            <Label variant="small" color="textSoft">
              {settings.mode === 'auto' ? 'One reviewer checks the actions of all bots and apps.' : 'Outside events can start actions too. Ask first and Never allow still apply.'}
            </Label>
            {settings.mode === 'auto' && <Fact name="Reviewer model" value={reviewer ? reviewer.model : reviewer === null ? 'Same as the chat' : 'Automatic'} />}
          </Card>
          {RULE_LISTS.map(({ key, title, note }) => (
            <Card key={key} style={styles.rules}>
              <Label variant="heading">{title}</Label>
              <Label variant="small" color="textSoft">{note}</Label>
              {settings[key].length === 0 && <Label color="textSoft">No rules</Label>}
              {settings[key].map((rule) => <Row key={rule} title={rule} {...(!isLocked && { onPress: () => setEdit({ list: key, old: rule, text: rule }) })} />)}
              {data.canEdit && settings[key].length < MAX_RULES && <Button label="Add rule" icon="plus" kind="soft" feel="tap" disabled={isBusy} onPress={() => setEdit({ list: key, old: null, text: '' })} />}
            </Card>
          ))}
        </>
      )}
      <Sheet title={edit?.old ? 'Edit rule' : 'Add rule'} isOpen={edit !== null} onClose={() => setEdit(null)}>
        {edit && (
          <View style={styles.card}>
            <Field label={RULE_LISTS.find(({ key }) => key === edit.list)!.title} placeholder="Delete files outside my projects" value={edit.text} onChangeText={(text) => setEdit({ ...edit, text })} editable={!isBusy} maxLength={1_000} multiline autoFocus />
            <Button label="Save" isBusy={isBusy} disabled={!edit.text.trim()} onPress={() => void save(edit.text)} />
            {edit.old !== null && <Button label="Delete rule" kind="danger" feel="tap" disabled={isBusy} onPress={() => void save(null)} />}
          </View>
        )}
      </Sheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.m },
  rules: { gap: space.s },
});
