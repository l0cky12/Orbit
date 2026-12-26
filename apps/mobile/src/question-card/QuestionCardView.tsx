import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import type { Settlement } from '../api/schema';
import { useStore } from '../state/use-store';
import { Button } from '../ui/Button';
import { Card } from '../ui/Glass';
import { haptics } from '../ui/haptics';
import { Label } from '../ui/Label';
import { space, TOUCH, useTheme, type Theme } from '../ui/theme';
import { answerTo, type Question, type QuestionCard } from './card';
import { answersIn, drafts, isAnswered, NEW_DRAFT, pickOf, withCustom, withOption, type Draft } from './draft';

export type Settle = (callId: string, settlement: Settlement) => void;

const CUSTOM_LIMIT = 2_000;
const letterOf = (at: number) => String.fromCharCode(65 + at);

type Style = Question['options'][number]['style'];

function colorsOf(theme: Theme, style: Style, isPicked: boolean): { fill: string; ink: string; text: string } {
  const text = style === 'danger' ? theme.danger : theme.text;
  if (isPicked) return { fill: style === 'danger' ? theme.stop : theme.accentFill, ink: '#ffffff', text };
  if (style === 'danger') return { fill: theme.dangerFill, ink: theme.danger, text };
  return style === 'primary' ? { fill: theme.pick, ink: theme.accent, text } : { fill: theme.key, ink: theme.textSoft, text };
}

function Letter({ at, fill, ink }: { at: number; fill: string; ink: string }) {
  return (
    <View style={[styles.letter, { backgroundColor: fill }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Label variant="small" style={[styles.letterText, { color: ink }]}>
        {letterOf(at)}
      </Label>
    </View>
  );
}

type Props = { sessionId: string | null; card: QuestionCard; isBusy: boolean; onSettle: Settle };

export function QuestionCardView({ card, ...rest }: Props) {
  return card.settlement ? <Settled card={card} isDismissed={card.settlement.state === 'dismissed'} /> : <Open card={card} {...rest} />;
}

function Open({ sessionId, card: { callId, questions }, isBusy, onSettle }: Props) {
  const theme = useTheme();
  /** Call ids repeat from one session to the next. */
  const key = `${sessionId} ${callId}`;
  const draft = useStore(drafts)[key] ?? NEW_DRAFT;
  const save = (next: Draft) => drafts.set({ [key]: next });
  const question = questions[draft.step];
  if (!question) return null;
  const isMultiple = question.select === 'multiple';
  const isStepped = questions.length > 1;
  const isLast = draft.step === questions.length - 1;
  const pick = pickOf(draft, question);

  const goOn = (from: Draft) => {
    if (isBusy || !isAnswered(pickOf(from, question))) return;
    if (isLast) onSettle(callId, { state: 'answered', answers: answersIn(from, questions) });
    else save({ ...from, step: from.step + 1 });
  };
  const choose = (optionId: string) => {
    haptics.tap();
    const next = withOption(draft, question, optionId);
    save(next);
    if (!isMultiple && !(isStepped && isLast)) goOn(next);
  };

  return (
    <Card style={styles.card}>
      <View style={styles.head}>
        {isStepped && (
          <Label variant="small" color="textFaint">
            {`Question ${draft.step + 1} of ${questions.length}`}
          </Label>
        )}
        <Label variant="strong" accessibilityRole="header">
          {question.prompt}
        </Label>
        {isMultiple && (
          <Label variant="small" color="textSoft">
            Pick as many as you like
          </Label>
        )}
      </View>
      <View accessibilityRole={isMultiple ? undefined : 'radiogroup'}>
        {question.options.map(({ id, label, style }, at) => {
          const isPicked = pick.optionIds.includes(id);
          const { text, ...letter } = colorsOf(theme, style, isPicked);
          return (
            <Pressable
              key={id}
              testID={`option-${id}`}
              accessibilityRole={isMultiple ? 'checkbox' : 'radio'}
              accessibilityLabel={style === 'primary' ? `${label}, recommended` : label}
              accessibilityState={{ checked: isPicked, disabled: isBusy }}
              disabled={isBusy}
              onPress={() => choose(id)}
              style={({ pressed }) => [styles.option, { opacity: isBusy ? 0.5 : pressed ? 0.6 : 1 }]}
            >
              <Letter at={at} {...letter} />
              <Label style={[styles.grow, { color: text }]}>{label}</Label>
              {style === 'primary' && (
                <Label variant="small" color="accent">
                  Recommended
                </Label>
              )}
            </Pressable>
          );
        })}
        {question.allowCustom && (
          <View style={[styles.option, { opacity: isBusy ? 0.5 : 1 }]}>
            <Letter at={question.options.length} {...colorsOf(theme, 'default', Boolean(pick.custom?.trim()))} />
            <TextInput
              testID="option-other"
              accessibilityLabel="Other"
              placeholder="Other"
              placeholderTextColor={theme.textFaint}
              selectionColor={theme.accentFill}
              keyboardAppearance={theme.isDark ? 'dark' : 'light'}
              returnKeyType={isLast ? 'send' : 'next'}
              maxLength={CUSTOM_LIMIT}
              editable={!isBusy}
              value={pick.custom ?? ''}
              onChangeText={(text) => save(withCustom(draft, question, text))}
              onSubmitEditing={() => goOn(draft)}
              style={[styles.input, { color: theme.text, borderColor: theme.glassEdge, backgroundColor: theme.wash }]}
            />
          </View>
        )}
      </View>
      <View style={styles.actions}>
        <Button label={isStepped ? 'Skip all' : 'Skip'} kind="soft" feel="tap" disabled={isBusy} onPress={() => onSettle(callId, { state: 'dismissed' })} style={styles.action} />
        <View style={styles.grow} />
        {draft.step > 0 && <Button label="Back" kind="soft" feel="tap" disabled={isBusy} onPress={() => save({ ...draft, step: draft.step - 1 })} style={styles.action} />}
        {(isStepped || isMultiple || question.allowCustom) && (
          <Button label={isLast ? 'Submit' : 'Next'} disabled={isBusy || !isAnswered(pick)} onPress={() => goOn(draft)} style={styles.action} />
        )}
      </View>
    </Card>
  );
}

function Settled({ card, isDismissed }: { card: QuestionCard; isDismissed: boolean }) {
  const theme = useTheme();
  const chosen = { fill: theme.accentFill, ink: '#ffffff' };
  return (
    <Card style={styles.card}>
      {card.questions.map((question) => {
        const answer = answerTo(card, question);
        return (
          <View key={question.id}>
            <Label variant="strong" color="textSoft">
              {question.prompt}
            </Label>
            {question.options.map(
              ({ id, label }, at) =>
                answer?.optionIds.includes(id) && (
                  <View key={id} style={styles.option}>
                    <Letter at={at} {...chosen} />
                    <Label style={styles.grow}>{label}</Label>
                  </View>
                ),
            )}
            {answer?.custom && (
              <View style={styles.option}>
                <Letter at={question.options.length} {...chosen} />
                <Label style={styles.grow}>{answer.custom}</Label>
              </View>
            )}
          </View>
        );
      })}
      {isDismissed && (
        <Label variant="small" color="textFaint">
          Skipped
        </Label>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.m },
  head: { gap: space.xs },
  grow: { flex: 1 },
  option: { minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', gap: space.m, paddingVertical: space.xs },
  letter: { width: 26, height: 26, borderRadius: 8, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center' },
  letterText: { fontWeight: '600' },
  input: { flex: 1, minHeight: TOUCH, borderRadius: 14, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: space.m, fontSize: 16 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: space.s },
  action: { minHeight: TOUCH, paddingHorizontal: 18 },
});
