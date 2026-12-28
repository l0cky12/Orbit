import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActionSheetIOS, ActivityIndicator, FlatList, KeyboardAvoidingView, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Overview, Settlement } from '../../api/schema';
import { DraftSendCard } from '../../cards/draft-send/DraftSendCard';
import { ActivitySheet } from '../../chat/ActivitySheet';
import { Composer } from '../../chat/Composer';
import { EntryRow, OutgoingRow } from '../../chat/EntryRow';
import { draftStatus } from '../../chat/draft-status';
import { FollowUpSheet } from '../../chat/FollowUpSheet';
import { ModelSheet } from '../../chat/ModelSheet';
import { useChat } from '../../chat/use-chat';
import { useFollowUps } from '../../chat/use-follow-ups';
import { useMessageMenu } from '../../chat/use-message-menu';
import { cardFocus, sourceEntry, type CardFocus } from '../../decisions/source';
import { providerGroups, selectionText } from '../../lib/models';
import { PageSplit } from '../../pages/PageSplit';
import { connection, useClient } from '../../state/app';
import { selectionOf } from '../../state/chat';
import { NEW_CHAT } from '../../state/connection';
import { callsOf, chatEntries, statusOf } from '../../state/transcript';
import { useStore } from '../../state/use-store';
import { Button, IconButton } from '../../ui/Button';
import { Glass } from '../../ui/Glass';
import { Label } from '../../ui/Label';
import { OfflineBanner } from '../../ui/OfflineBanner';
import { Notice } from '../../ui/Screen';
import { Sky } from '../../ui/Sky';
import { space, TOUCH, useTheme } from '../../ui/theme';
import { Toast } from '../../ui/Toast';
import { SessionSubagents } from '../../rooms/SubagentPills';

const NEAR_END = 120;

export default function ChatScreen() {
  const params = useLocalSearchParams<{ id: string; draft?: string; decision?: string; callId?: string; draftId?: string }>();
  const { id, draft = '', decision, callId, draftId } = params;
  return <ChatView key={JSON.stringify([id, decision, callId, draftId])} sessionId={id === 'new' ? null : id} draft={draft} card={cardFocus(params)} />;
}

function useOverview() {
  const client = useClient();
  const [state, setState] = useState<{ overview?: Overview; error?: unknown }>({});
  const load = useCallback(() => {
    setState(({ overview }) => (overview ? { overview } : {}));
    client.overview().then(
      (overview) => setState({ overview }),
      (error: unknown) => setState((before) => ({ ...before, error })),
    );
  }, [client]);
  return { ...state, load };
}

function ChatView({ sessionId, draft, card }: { sessionId: string | null; draft: string; card?: CardFocus }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const { chat, state } = useChat(sessionId);
  const { overview, error: overviewError, load: loadOverview } = useOverview();
  const [sheet, setSheet] = useState<'activity' | 'model' | 'follow-ups' | null>(null);
  const [fullChat, setFullChat] = useState(false);
  const focus = fullChat ? undefined : card;
  const key = state.sessionId ?? NEW_CHAT;
  /** What you typed is read from the phone's own copy, so that the text on screen is the text that is kept. */
  const { byChat: typed, saving: draftSaving } = useStore(connection.drafts.store);
  const { saving: unsentSaving } = useStore(connection.unsent.store);
  const text = typed[key]?.text ?? '';
  useEffect(() => {
    // Words that another screen hands over join what was already typed here. The two are never sent without a tap on Send.
    if (draft && !chat.draft().includes(draft)) chat.type([chat.draft(), draft].filter(Boolean).join('\n'));
  }, [chat, draft]);
  const list = useRef<FlatList>(null);
  /** `FlatList.scrollToEnd` guesses from the rows it has measured. A chat that arrives at once has none, so the list would stay at the top. */
  const scrollToEnd = (animated: boolean) => list.current?.getNativeScrollRef()?.scrollToEnd({ animated });
  const isNearEnd = useRef(true);
  const isDragged = useRef(false);

  const { reach } = useStore(connection.store);
  const isOffline = reach.status === 'offline';
  const followUps = useFollowUps(focus ? null : state.sessionId, !isOffline);
  const { queue } = followUps;
  useEffect(() => {
    if (!isOffline) chat.reconnect();
  }, [isOffline, chat]);

  const { transcript, outgoing, phase, deciding, stopping, problem, link } = state;
  const showsProblem = problem !== null && !(isOffline && phase === 'loading');
  const selection = selectionOf(state);
  const status = statusOf(transcript);
  const entries = useMemo(() => chatEntries(transcript), [transcript]);
  const original = focus && focus.kind !== 'draft' ? sourceEntry(entries, focus.kind, focus.callId) : undefined;
  const stop = useCallback(() => {
    const active = chat.store.get().transcript.active ?? [];
    if (active.length < 2) return void chat.stop();
    ActionSheetIOS.showActionSheetWithOptions({
      title: 'Which request should I stop?',
      options: [...active.map(item => item.text.slice(0, 80)), 'Cancel'],
      cancelButtonIndex: active.length,
    }, index => {
      const item = active[index];
      if (item) void chat.stop(item.turnId);
    });
  }, [chat]);
  const decide = useCallback((callId: string, decision: 'approve' | 'deny') => void chat.decide(callId, decision), [chat]);
  const settle = useCallback((callId: string, settlement: Settlement) => void chat.settleQuestionCard(callId, settlement), [chat]);
  const edit = () => void chat.edit();
  const discard = () => void chat.discard();
  const openActivity = useCallback(() => setSheet('activity'), []);
  const followEnd = useCallback(() => {
    isNearEnd.current = true;
  }, []);
  const { openMenu, notice } = useMessageMenu(chat, followEnd);
  const top = insets.top + TOUCH + space.l;
  const [bannerHeight, setBannerHeight] = useState(0);
  const listTop = isOffline ? top + bannerHeight + space.s : top;

  return (
    <Sky>
      <PageSplit transcript={transcript}>
      <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={space.s - insets.bottom} style={styles.fill}>
        <FlatList
          ref={list}
          data={focus ? (original ? [original] : []) : entries}
          keyExtractor={({ id }) => id}
          renderItem={({ item }) => <EntryRow sessionId={state.sessionId} entry={item} deciding={deciding} isRunning={status !== null} onDecide={decide} onSettle={settle} onOpenMenu={openMenu} />}
          contentContainerStyle={[styles.list, { paddingTop: listTop + space.s }]}
          scrollIndicatorInsets={{ top: listTop }}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          onScrollBeginDrag={() => {
            isDragged.current = true;
          }}
          onMomentumScrollEnd={() => {
            isDragged.current = false;
          }}
          onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
            if (isDragged.current) isNearEnd.current = contentOffset.y + layoutMeasurement.height > contentSize.height - NEAR_END;
          }}
          scrollEventThrottle={64}
          onContentSizeChange={() => !focus && isNearEnd.current && scrollToEnd(transcript.turnId !== null)}
          onLayout={() => !focus && isNearEnd.current && scrollToEnd(false)}
          ListHeaderComponent={focus && <Button label="Open full chat" kind="soft" onPress={() => setFullChat(true)} />}
          ListEmptyComponent={
            focus?.kind === 'draft' ? (
              <DraftSendCard id={focus.draftId} fallback={<Label color="textSoft">Loading original draft…</Label>} />
            ) : phase === 'loading' ? (
              <ActivityIndicator color={theme.textSoft} style={styles.loading} />
            ) : focus && phase === 'ready' ? (
              <Label color="textSoft">This card is closed.</Label>
            ) : phase === 'new' && !outgoing ? (
              <Notice icon="sparkles" title="What can I do for you?" text="Skydocked works on your computer. It asks before it changes a file or runs a command." />
            ) : undefined
          }
          ListFooterComponent={
            !focus && outgoing ? (
              <OutgoingRow outgoing={outgoing} saving={unsentSaving} onRetry={() => void chat.retry()} onEdit={edit} onDiscard={discard} />
            ) : undefined
          }
        />

        {showsProblem && (
          <Pressable disabled={phase === 'failed'} accessibilityRole="alert" accessibilityHint="Hides this message" onPress={chat.dismissProblem} style={[styles.problem, { backgroundColor: theme.dangerFill }]}>
            <Label variant="small" color="danger" style={styles.problemText}>
              {problem}
            </Label>
            {phase === 'failed' && (
              <Button
                label="Try again"
                kind="soft"
                style={styles.again}
                onPress={() => {
                  chat.pause();
                  chat.resume();
                }}
              />
            )}
          </Pressable>
        )}
        {!focus && <SessionSubagents sessionId={state.sessionId} />}
        {queue && (queue.paused || queue.messages.length > 0) && (
          <Button label={`${queue.messages.length} queued${queue.paused ? ' · Paused' : ''}`} kind="soft" onPress={() => setSheet('follow-ups')} style={styles.queue} />
        )}
        {!focus && followUps.problem && sheet !== 'follow-ups' && <Label color="danger" accessibilityRole="alert" style={styles.queue}>{followUps.problem}</Label>}
        {!focus && <Composer
          text={text}
          onChangeText={chat.type}
          saved={draftStatus(draftSaving, text !== '')}
          isSaveFailing={draftSaving === 'failed'}
          model={selectionText(selection, overview && providerGroups(overview))}
          status={status}
          canSend={(phase === 'new' || phase === 'ready') && !followUps.busy}
          onSend={(message) => {
            isNearEnd.current = true;
            if (typed[key]?.followUpId) void followUps.enqueue(selection);
            else void chat.send(message);
          }}
          onPickModel={() => {
            setSheet('model');
            loadOverview();
          }}
        />}
        <View style={{ height: Math.max(insets.bottom, space.m) }} />
      </KeyboardAvoidingView>

      <View style={[styles.head, { top: insets.top + space.xs }]} pointerEvents="box-none">
        <IconButton icon="chevron.left" label="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
        <Glass style={styles.name}>
          <Label variant="strong" numberOfLines={1}>
            {transcript.title || 'New chat'}
          </Label>
          {link === 'reconnecting' && phase !== 'failed' && !isOffline && (
            <Label variant="small" color="warn">
              Reconnecting
            </Label>
          )}
        </Glass>
        {state.sessionId && <IconButton icon="scope" label="Track goal" onPress={() => router.push({ pathname: "/goals", params: { sourceKind: "chat", sourceId: state.sessionId ?? "" } })} />}
        <IconButton icon="list.bullet.rectangle" label="Activity" badge={callsOf(transcript).length} onPress={openActivity} />
      </View>
      {reach.status === 'offline' && (
        <View style={[styles.banner, { top }]} onLayout={({ nativeEvent }) => setBannerHeight(nativeEvent.layout.height)}>
          <OfflineBanner reach={reach} onRetry={connection.reconnect} />
        </View>
      )}
      {notice !== null && <Toast text={notice} top={listTop} />}

      <ActivitySheet transcript={transcript} deciding={deciding} isStopping={stopping} isOpen={sheet === 'activity'} onClose={() => setSheet(null)} onDecide={decide} onStop={stop} />
      {sheet === 'follow-ups' && <FollowUpSheet followUps={followUps} online={!isOffline} onClose={() => setSheet(null)} />}
      <ModelSheet
        overview={overview}
        error={overviewError}
        selection={selection}
        isOpen={sheet === 'model'}
        onClose={() => setSheet(null)}
        onRetry={loadOverview}
        onPick={(picked) => {
          chat.choose(picked);
          connection.rememberChoice(picked);
        }}
      />
      </PageSplit>
    </Sky>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  list: { flexGrow: 1, gap: space.l, padding: space.l, width: '100%', maxWidth: 768, alignSelf: 'center' },
  loading: { marginTop: 80 },
  head: { position: 'absolute', left: space.m, right: space.m, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.s },
  banner: { position: 'absolute', left: space.m, right: space.m },
  name: { flexShrink: 1, minHeight: TOUCH, paddingHorizontal: space.l, justifyContent: 'center', alignItems: 'center' },
  problem: { flexDirection: 'row', alignItems: 'center', gap: space.m, marginHorizontal: space.m, padding: space.m, borderRadius: 16, borderCurve: 'continuous' },
  problemText: { flex: 1 },
  again: { minHeight: 44 },
  queue: { alignSelf: 'flex-start', marginHorizontal: space.m },
});
