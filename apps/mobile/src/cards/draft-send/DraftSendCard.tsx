import { useCallback, useState, type ReactNode } from 'react';
import { AppState, Pressable, StyleSheet, View, type TextInputProps } from 'react-native';
import { useClient } from '../../state/app';
import { useFocusedEffect } from '../../state/use-focused-effect';
import { useStore } from '../../state/use-store';
import { Button } from '../../ui/Button';
import { Field } from '../../ui/Field';
import { Card } from '../../ui/Glass';
import { Icon } from '../../ui/Icon';
import { Label } from '../../ui/Label';
import { Chip } from '../../ui/Row';
import { space, TOUCH, useTheme } from '../../ui/theme';
import { draftOnScreen, sharedEditor, type DraftEditor, type Shown } from './editor';
import type { Changes, Draft, DraftCard, GmailDraft, SlackDraft } from './schema';

const POLL_MS = 4_000;

const SERVICES = {
  gmail: { app: 'Gmail', icon: 'envelope', reply: 'Replies in an existing conversation' },
  slack: { app: 'Slack', icon: 'number', reply: 'Replies in a thread' },
} as const;

const ADDRESS: TextInputProps = { autoCapitalize: 'none', autoCorrect: false, keyboardType: 'email-address' };

const recipientOf = (draft: Draft) => (draft.service === 'gmail' ? draft.to : draft.target);
const isReply = (draft: Draft) => (draft.service === 'gmail' ? draft.threadId : draft.threadTs) !== '';
const isSettled = ({ state }: DraftCard) => state === 'sent' || state === 'discarded';
const sentText = (sentAt: string) => new Date(sentAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

type FieldsProps<T> = { draft: T; editable: boolean; onEdit: (changes: Changes) => void };

function TextButton({ label, disabled, onPress }: { label: string; disabled: boolean; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={styles.link}>
      <Label variant="small" style={{ color: theme.accent }}>
        {label}
      </Label>
    </Pressable>
  );
}

function GmailFields({ draft, editable, onEdit }: FieldsProps<GmailDraft>) {
  const [asked, setAsked] = useState(false);
  const showsCopies = asked || draft.cc !== '' || draft.bcc !== '';
  const field = (label: string, key: 'account' | 'to' | 'cc' | 'bcc' | 'subject', more: TextInputProps) => (
    <Field label={label} value={draft[key]} editable={editable} onChangeText={(value) => onEdit({ [key]: value })} {...more} />
  );
  return (
    <>
      {field('From', 'account', { ...ADDRESS, placeholder: 'Your connected account' })}
      {field('To', 'to', { ...ADDRESS, placeholder: 'name@example.com' })}
      {showsCopies ? (
        <>
          {field('Cc', 'cc', ADDRESS)}
          {field('Bcc', 'bcc', ADDRESS)}
        </>
      ) : (
        <TextButton label="Add Cc or Bcc" disabled={!editable} onPress={() => setAsked(true)} />
      )}
      {field('Subject', 'subject', {})}
    </>
  );
}

const SlackFields = ({ draft, editable, onEdit }: FieldsProps<SlackDraft>) => (
  <Field label="To" value={draft.target} editable={editable} placeholder="#channel or @person" autoCapitalize="none" autoCorrect={false} onChangeText={(target) => onEdit({ target })} />
);

function Head({ draft, children }: { draft: Draft; children: ReactNode }) {
  const theme = useTheme();
  const { app, icon } = SERVICES[draft.service];
  return (
    <View style={styles.head}>
      <Icon name={icon} size={18} color={theme.text} />
      <Label variant="strong" style={styles.grow}>
        {app}
      </Label>
      {children}
    </View>
  );
}

const Said = ({ label, text }: { label: string; text: string }) =>
  text !== '' && (
    <Label selectable>
      <Label color="textSoft">{`${label}  `}</Label>
      {text}
    </Label>
  );

function SettledCard({ card: { draft, state, sentAt, unconfirmed } }: { card: DraftCard }) {
  const theme = useTheme();
  const [isOpened, setOpened] = useState(false);
  return (
    <Card>
      <Head draft={draft}>
        <Chip text={state === 'sent' ? 'Sent' : 'Discarded'} tone={state === 'sent' ? 'good' : 'quiet'} />
      </Head>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpened }} accessibilityHint="Shows the message" onPress={() => setOpened(!isOpened)} style={styles.summary}>
        <View style={styles.grow}>
          <Label numberOfLines={isOpened ? 0 : 1}>{recipientOf(draft)}</Label>
          {sentAt !== null && (
            <Label variant="small" color="textFaint">
              {sentText(sentAt)}
            </Label>
          )}
          {unconfirmed && (
            <Label variant="small" color="warn">
              It may have been sent before you discarded it
            </Label>
          )}
        </View>
        <Icon name={isOpened ? 'chevron.up' : 'chevron.down'} size={12} color={theme.textFaint} />
      </Pressable>
      {isOpened && (
        <>
          {draft.service === 'gmail' && (
            <>
              <Said label="From" text={draft.account} />
              <Said label="Cc" text={draft.cc} />
              <Said label="Bcc" text={draft.bcc} />
              <Said label="Subject" text={draft.subject} />
            </>
          )}
          <Label selectable>{draft.body}</Label>
        </>
      )}
    </Card>
  );
}

type ViewProps = Omit<Shown, 'card'> & { card: DraftCard; editor: Pick<DraftEditor, 'edit' | 'flush' | 'send' | 'discard'> };

const FAILED = { note: 'Not sent', tone: 'danger', action: 'Send again' } as const;
const UNCONFIRMED = { note: 'Not confirmed', tone: 'danger', action: 'Send anyway' } as const;
const PENDING = { note: 'Draft', tone: 'quiet', action: 'Send' } as const;

export function DraftSendView({ card, unsaved, busy, trouble, editor }: ViewProps) {
  const theme = useTheme();
  if (isSettled(card)) return <SettledCard card={card} />;
  const draft = draftOnScreen(card, unsaved);
  const isSending = card.state === 'sending' || busy === 'send';
  const editable = !isSending && busy === null;
  const { note, tone, action } = card.state !== 'failed' ? PENDING : card.unconfirmed ? UNCONFIRMED : FAILED;
  const problems = isSending ? [] : [...new Set([card.error, trouble?.text])].flatMap((text) => text ?? []);
  const fields = { editable, onEdit: editor.edit };
  return (
    <Card style={[styles.card, card.state === 'failed' && !isSending && { borderColor: theme.danger }]}>
      <Head draft={draft}>
        <Chip text={isSending ? 'Sending' : note} tone={isSending ? 'quiet' : tone} />
      </Head>
      {draft.service === 'gmail' ? <GmailFields draft={draft} {...fields} /> : <SlackFields draft={draft} {...fields} />}
      <Field label="Message" value={draft.body} editable={editable} multiline onChangeText={(body) => editor.edit({ body })} onBlur={editor.flush} style={styles.message} />
      {isReply(draft) && (
        <View style={styles.reply}>
          <Label variant="small" color="textSoft" style={styles.grow}>
            {SERVICES[draft.service].reply}
          </Label>
          <TextButton label="Remove reply" disabled={!editable} onPress={() => editor.edit(draft.service === 'gmail' ? { threadId: '' } : { threadTs: '' })} />
        </View>
      )}
      {problems.map((text) => (
        <Label variant="small" color="danger" accessibilityRole="alert" selectable key={text}>
          {text}
        </Label>
      ))}
      <View style={styles.choices}>
        <Button label="Discard" kind="soft" disabled={!editable} onPress={() => void editor.discard()} style={styles.choice} />
        <Button label={action} isBusy={isSending} disabled={busy === 'discard'} onPress={() => void editor.send()} style={styles.choice} />
      </View>
    </Card>
  );
}

export function DraftSendCard({ id, fallback }: { id: string; fallback: ReactNode }) {
  const editor = sharedEditor(useClient(), id);
  const { card, ...shown } = useStore(editor.store);
  const mayChange = card === null || !isSettled(card);
  useFocusedEffect(
    useCallback(() => {
      if (!mayChange) return undefined;
      editor.sync();
      const timer = setInterval(() => AppState.currentState === 'active' && editor.sync(), POLL_MS);
      const watching = AppState.addEventListener('change', (next) => (next === 'active' ? editor.sync() : editor.flush()));
      return () => {
        clearInterval(timer);
        watching.remove();
        editor.flush();
      };
    }, [editor, mayChange]),
  );
  return card === null ? fallback : <DraftSendView card={card} {...shown} editor={editor} />;
}

const styles = StyleSheet.create({
  card: { gap: space.m },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.s },
  grow: { flex: 1 },
  link: { minHeight: TOUCH, justifyContent: 'center' },
  summary: { minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', gap: space.m },
  message: { minHeight: 120, maxHeight: 320, textAlignVertical: 'top' },
  reply: { flexDirection: 'row', alignItems: 'center', gap: space.m },
  choices: { flexDirection: 'row', gap: space.m },
  choice: { flex: 1, paddingHorizontal: space.m },
});
