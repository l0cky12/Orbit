import { useCallback, useState, type ReactNode } from 'react';
import { AppState, Linking, Pressable, StyleSheet, View, type TextInputProps } from 'react-native';
import { useClient } from '../../state/app';
import { useFocusedEffect } from '../../state/use-focused-effect';
import { useStore } from '../../state/use-store';
import { Button } from '../../ui/Button';
import { Choices } from '../../ui/Choices';
import { Field } from '../../ui/Field';
import { Card } from '../../ui/Glass';
import { Icon } from '../../ui/Icon';
import { Label } from '../../ui/Label';
import { Chip } from '../../ui/Row';
import { space, TOUCH, useTheme } from '../../ui/theme';
import { conflictWarning, draftOnScreen, reviewedSlack, sharedEditor, type DraftCard, type DraftEditor, type Shown } from './editor';
import type { Changes, Draft, GmailDraft, SlackDraft } from './schema';

const POLL_MS = 4_000;

const SERVICES = {
  gmail: { app: 'Gmail', icon: 'envelope', reply: 'Replies in an existing conversation' },
  slack: { app: 'Slack', icon: 'number' },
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

const workspaceOf = (draft: SlackDraft, workspaces: NonNullable<DraftCard['slackWorkspaces']>) => workspaces.find(({ id, host }) => draft.workspace === id || draft.workspace === host)?.id;

const SlackFields = ({ draft, workspaces, editable, onEdit }: FieldsProps<SlackDraft> & { workspaces: NonNullable<DraftCard['slackWorkspaces']> }) => (
  <>
    {workspaces.length > 0 && (
      <>
        <Label variant="small" color="textSoft">Workspace</Label>
        <Choices options={workspaces.map(({ id, name, host }) => ({ value: id, label: `${name} (${host})` }))} chosen={[workspaceOf(draft, workspaces) ?? '']} disabled={!editable}
          onPick={(workspace) => {
            const prior = workspaceOf(draft, workspaces);
            if (workspace !== prior) onEdit({ workspace, ...(draft.workspace && { threadTs: '' }) });
          }} />
      </>
    )}
    <Field label="To" value={draft.target} editable={editable} placeholder="#channel or @person" autoCapitalize="none" autoCorrect={false} onChangeText={(target) => onEdit({ target, threadTs: '' })} />
  </>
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

const channelText = ({ name, id }: NonNullable<DraftCard['slackDelivery']>['channel']) => name.startsWith('@') || name === id ? name : `#${name}`;

const SlackPlace = ({ workspace, channel }: NonNullable<DraftCard['slackDelivery']>) => (
  <>
    <Said label="Workspace" text={`${workspace.name} (${workspace.host})`} />
    <Said label="Channel" text={channelText(channel)} />
  </>
);

const SlackLink = ({ url, check = false }: { url: string; check?: boolean }) => (
  <TextButton label={check ? 'Check in Slack' : 'View message in Slack'} disabled={false} onPress={() => void Linking.openURL(url).catch(() => {})} />
);

function SettledCard({ card: { draft, state, sentAt, unconfirmed, slackDelivery } }: { card: DraftCard }) {
  const theme = useTheme();
  const [isOpened, setOpened] = useState(false);
  return (
    <Card>
      <Head draft={draft}>
        <Chip text={state === 'sent' ? 'Sent' : 'Discarded'} tone={state === 'sent' ? 'good' : 'quiet'} />
      </Head>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpened }} accessibilityHint="Shows the message" onPress={() => setOpened(!isOpened)} style={styles.summary}>
        <View style={styles.grow}>
          <Label numberOfLines={isOpened ? 0 : 1}>{slackDelivery ? `${slackDelivery.workspace.name} · ${channelText(slackDelivery.channel)}` : recipientOf(draft)}</Label>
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
      {slackDelivery && (state === 'sent' || unconfirmed) && <SlackLink url={slackDelivery.url} check={unconfirmed} />}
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
          {slackDelivery && <SlackPlace {...slackDelivery} />}
          <Label selectable>{draft.body}</Label>
        </>
      )}
    </Card>
  );
}

type ViewProps = Omit<Shown, 'card'> & { card: DraftCard; editor: Pick<DraftEditor, 'edit' | 'flush' | 'review' | 'send' | 'discard' | 'resolve'> };

const FAILED = { note: 'Not sent', tone: 'danger', action: 'Send again' } as const;
const UNCONFIRMED = { note: 'Not confirmed', tone: 'danger', action: 'Send anyway' } as const;
const PENDING = { note: 'Draft', tone: 'quiet', action: 'Send' } as const;

function LocalCopy({ card, conflicts, unsaved, editor }: ViewProps) {
  const canMerge = !isSettled(card) && card.state !== 'sending' && !(card.draft.service === 'slack' && card.unconfirmed);
  return (
    <View style={styles.card}>
      <Label variant="small" color="danger" accessibilityRole="alert">{conflictWarning(card)}</Label>
      {conflicts.map(field => (
        <View key={field}>
          <Label selectable>{`Local ${field}  ${unsaved[field] || '(empty)'}`}</Label>
          {canMerge && <Label selectable>{`Saved ${field}  ${Reflect.get(card.draft, field) || '(empty)'}`}</Label>}
        </View>
      ))}
      {canMerge && <Button label="Keep my edits" kind="soft" onPress={() => editor.resolve('local')} />}
      <Button label={canMerge ? 'Use saved values' : 'Dismiss local edits'} kind="soft" onPress={() => editor.resolve('remote')} />
    </View>
  );
}

export function DraftSendView(props: ViewProps) {
  const { card, unsaved, busy, trouble, editor, conflicts } = props;
  const theme = useTheme();
  const blocked = conflicts.length > 0;
  const localCopy = blocked && <LocalCopy {...props} />;
  if (isSettled(card)) return <><SettledCard card={card} />{localCopy}</>;
  const draft = blocked && card.unconfirmed ? card.draft : draftOnScreen(card, unsaved);
  const isSending = card.state === 'sending' || busy === 'send';
  const isSlack = draft.service === 'slack';
  const isUnconfirmed = isSlack && card.unconfirmed;
  const disabled = isSending || busy !== null || blocked;
  const editable = !disabled && !isUnconfirmed;
  const workspaces = card.slackWorkspaces ?? [];
  const reviewed = reviewedSlack(card, unsaved);
  const needsReview = isSlack && !reviewed;
  const canPost = !isSlack || workspaceOf(draft, workspaces) !== undefined;
  const { note, tone, action } = card.state !== 'failed' ? { ...PENDING, note: reviewed ? 'Ready to send' : PENDING.note } : card.unconfirmed ? UNCONFIRMED : FAILED;
  const problems = blocked || isSending ? [] : [...new Set([card.error, trouble?.text])].flatMap((text) => text ?? []);
  const fields = { editable, onEdit: editor.edit };
  return (
    <Card style={[styles.card, card.state === 'failed' && !isSending && { borderColor: theme.danger }]}>
      <Head draft={draft}>
        <Chip text={isSending ? 'Sending' : note} tone={isSending ? 'quiet' : tone} />
      </Head>
      {draft.service === 'gmail' ? <GmailFields draft={draft} {...fields} /> : <SlackFields draft={draft} workspaces={workspaces} {...fields} />}
      {reviewed && <SlackPlace {...reviewed} />}
      {isSlack && workspaces.length === 0 && !isUnconfirmed && <Label variant="small" color="danger">Slack posting is unavailable. Connect a workspace in Connect apps.</Label>}
      <Field label="Message" value={draft.body} editable={editable} multiline onChangeText={(body) => editor.edit({ body })} onBlur={editor.flush} style={styles.message} />
      {(isReply(draft) || reviewed) && (
        <View style={styles.reply}>
          <Label variant="small" color="textSoft" style={styles.grow}>
            {draft.service === 'gmail' ? SERVICES.gmail.reply : draft.threadTs ? `Replies in a thread (${draft.threadTs})` : 'New message'}
          </Label>
          {isReply(draft) && <TextButton label="Remove reply" disabled={!editable} onPress={() => editor.edit(draft.service === 'gmail' ? { threadId: '' } : { threadTs: '' })} />}
        </View>
      )}
      {localCopy}
      {problems.map((text) => (
        <Label variant="small" color="danger" accessibilityRole="alert" selectable key={text}>
          {text}
        </Label>
      ))}
      <View style={styles.choices}>
        <Button label="Discard" kind="soft" disabled={disabled} onPress={() => void editor.discard()} style={styles.choice} />
        {isUnconfirmed && card.slackDelivery && <SlackLink url={card.slackDelivery.url} check />}
        {isSlack && !isUnconfirmed && <Button label="Review" kind="soft" isBusy={busy === 'review'} disabled={disabled || !canPost || !needsReview} onPress={() => void editor.review()} style={styles.choice} />}
        {!isUnconfirmed && <Button label={action} isBusy={isSending} disabled={disabled || !canPost || needsReview} onPress={() => void editor.send()} style={styles.choice} />}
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
