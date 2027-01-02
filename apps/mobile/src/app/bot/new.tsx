import { randomUUID } from 'expo-crypto';
import { Redirect, useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { problemText } from '../../api/client';
import { BotAvatar } from '../../bots/BotAvatar';
import { COLORS, createBot, type NewBot } from '../../bots/new-bot';
import { toneOf } from '../../bots/palette';
import { useClient } from '../../state/app';
import { BackButton } from '../../ui/BackButton';
import { Button } from '../../ui/Button';
import { Field } from '../../ui/Field';
import { Card } from '../../ui/Glass';
import { haptics } from '../../ui/haptics';
import { Icon } from '../../ui/Icon';
import { Label } from '../../ui/Label';
import { Screen } from '../../ui/Screen';
import { radius, space, TOUCH, useTheme } from '../../ui/theme';

export default function NewBotScreen() {
  const router = useRouter();
  const client = useClient();
  const theme = useTheme();
  const [bot, setBot] = useState<NewBot>(() => ({ id: `bot-${randomUUID()}`, name: '', about: '', instructions: '', color: 'blue' }));
  const [isCreating, setCreating] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Only a Home keeps its Bots where a phone can add one.
  if (!client.account) return <Redirect href="/" />;

  const edit = (change: Partial<NewBot>) => setBot({ ...bot, ...change });
  const create = async () => {
    setCreating(true);
    setProblem(null);
    try {
      const chat = await createBot(client, bot);
      haptics.good();
      router.replace({ pathname: '/chat/[id]', params: { id: chat } });
    } catch (failure) {
      haptics.bad();
      setProblem(problemText(failure));
      setCreating(false);
    }
  };

  return (
    <Screen title="New Bot" lead={<BackButton fallback="/" />}>
      <View style={styles.face}><BotAvatar faces={[{ color: bot.color, shape: 'pebble', photo: undefined, spare: 0 }]} size={88} /></View>
      <Field testID="bot-name" label="Name" placeholder="Marlow" value={bot.name} onChangeText={(name) => edit({ name })} editable={!isCreating} maxLength={200} />
      <Field testID="bot-about" label="What it does (optional)" placeholder="Plans trips" value={bot.about} onChangeText={(about) => edit({ about })} editable={!isCreating} maxLength={200} />
      <Field
        testID="bot-instructions" label="Instructions (optional)" placeholder="Keep answers short. Ask before you book anything."
        value={bot.instructions} onChangeText={(instructions) => edit({ instructions })} editable={!isCreating} multiline maxLength={4_000} style={styles.instructions}
      />
      <Card style={styles.card}>
        <Label variant="small" color="textSoft">Color</Label>
        <View accessibilityRole="radiogroup" style={styles.colors}>
          {COLORS.map((color) => (
            <Pressable key={color} accessibilityRole="radio" accessibilityLabel={color} accessibilityState={{ checked: color === bot.color }} disabled={isCreating}
              onPress={() => { haptics.tap(); edit({ color }); }}
              style={[styles.color, { backgroundColor: toneOf(color, 0), borderColor: theme.glassEdge }]}>
              {color === bot.color && <Icon name="checkmark" size={18} color="#1A1917" weight="semibold" />}
            </Pressable>
          ))}
        </View>
      </Card>
      <Label variant="small" color="textSoft">The Bot starts with your default model. You can change the model in its chat.</Label>
      {problem && <Label variant="small" color="danger" accessibilityRole="alert">{problem}</Label>}
      <Button label="Create Bot" disabled={!bot.name.trim()} isBusy={isCreating} onPress={() => void create()} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  face: { alignItems: 'center' },
  instructions: { minHeight: 120, textAlignVertical: 'top' },
  card: { gap: space.m },
  colors: { flexDirection: 'row', flexWrap: 'wrap', gap: space.m },
  color: { width: TOUCH, height: TOUCH, borderRadius: radius.round, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
});
