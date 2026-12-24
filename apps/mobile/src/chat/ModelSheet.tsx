import { useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import type { Effort, Overview, Selection } from '../api/schema';
import { EFFORT_NAMES, providerGroups, providerName, type ModelOption, type ProviderGroup } from '../lib/models';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';
import { Card } from '../ui/Glass';
import { Label } from '../ui/Label';
import { Row } from '../ui/Row';
import { Trouble } from '../ui/Screen';
import { Sheet } from '../ui/Sheet';
import { useTheme } from '../ui/theme';

type Pick = (selection: Selection | null) => void;

function EffortRow({ efforts, value, onPick }: { efforts: readonly Effort[]; value: Effort | undefined; onPick: (effort: Effort | undefined) => void }) {
  return (
    <View style={styles.efforts}>
      {efforts.map((effort) => (
        <Button key={effort} label={EFFORT_NAMES[effort]} kind={effort === value ? 'solid' : 'soft'} feel="tap" style={styles.effort} onPress={() => onPick(effort === value ? undefined : effort)} />
      ))}
    </View>
  );
}

function OtherModel({ onPick }: { onPick: (model: string) => void }) {
  const [model, setModel] = useState('');
  return (
    <View style={styles.other}>
      <Field label="Another model" placeholder="Model name" value={model} onChangeText={setModel} autoCapitalize="none" autoCorrect={false} />
      {model.trim() !== '' && <Button label={`Use ${model.trim()}`} kind="soft" onPress={() => onPick(model.trim())} />}
    </View>
  );
}

function Group({ group, selection, onPick }: { group: ProviderGroup; selection: Selection | null; onPick: Pick }) {
  const { provider, name, models, acceptsOther, problem } = group;
  const isMine = selection?.provider === provider;
  const isTyped = isMine && selection.model !== undefined && !models.some(({ id }) => id === selection.model);
  const shown: readonly ModelOption[] = isTyped && selection.model ? [...models, { id: selection.model, name: selection.model, efforts: [] }] : models;
  return (
    <Card>
      <Label variant="strong">{name}</Label>
      {problem ? (
        <Label variant="small" color="textSoft">
          {problem}
        </Label>
      ) : (
        <>
          {shown.map((model) => {
            const isPicked = isMine && selection.model === model.id;
            return (
              <View key={model.id}>
                <Row title={model.name} isPicked={isPicked} onPress={() => onPick({ provider, model: model.id, effort: undefined })} />
                {isPicked && model.efforts.length > 0 && (
                  <EffortRow efforts={model.efforts} value={selection.effort ?? model.defaultEffort} onPick={(effort) => onPick({ provider, model: model.id, effort })} />
                )}
              </View>
            );
          })}
          {acceptsOther && <OtherModel onPick={(model) => onPick({ provider, model })} />}
        </>
      )}
    </Card>
  );
}

type Props = { overview: Overview | undefined; error: unknown; selection: Selection | null; isOpen: boolean; onClose: () => void; onRetry: () => void; onPick: Pick };

export function ModelSheet({ overview, error, selection, isOpen, onClose, onRetry, onPick }: Props) {
  const theme = useTheme();
  const configured = overview?.configured;
  return (
    <Sheet title="Model" isOpen={isOpen} onClose={onClose}>
      <Card>
        <Row
          title="Default"
          detail={configured ? [providerName(configured.provider), configured.model].filter(Boolean).join(', ') : 'The model that is set up on the computer'}
          isPicked={selection === null}
          onPress={() => onPick(null)}
        />
      </Card>
      {error ? <Trouble error={error} onRetry={onRetry} /> : null}
      {!overview && !error && (
        <View style={styles.loading}>
          <ActivityIndicator color={theme.textSoft} />
          <Label color="textSoft">Asking the computer which models it has</Label>
        </View>
      )}
      {overview && providerGroups(overview).map((group) => <Group key={group.provider} group={group} selection={selection} onPick={onPick} />)}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  efforts: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: 8 },
  effort: { minHeight: 44, paddingHorizontal: 16 },
  other: { gap: 8 },
  loading: { alignItems: 'center', gap: 12, padding: 24 },
});
