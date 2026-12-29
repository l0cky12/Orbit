import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { problemText } from '../../api/client';
import { ApprovalCard } from '../../chat/CallCard';
import { MessageRow } from '../../rooms/MessageRow';
import { draftStatus } from '../../chat/draft-status';
import { RoomComposer } from '../../rooms/RoomComposer';
import { callOf, workingText } from '../../rooms/room';
import type { ReplyChoice } from '../../rooms/schema';
import { createRoomSend } from '../../rooms/send';
import { SubagentPills } from '../../rooms/SubagentPills';
import { useActions } from '../../rooms/use-actions';
import { WaitingCardView } from '../../rooms/WaitingCards';
import { connection, useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { useStore } from '../../state/use-store';
import { Button, IconButton } from '../../ui/Button';
import { Card, Glass } from '../../ui/Glass';
import { haptics } from '../../ui/haptics';
import { Label } from '../../ui/Label';
import { OfflineBanner } from '../../ui/OfflineBanner';
import { Row } from '../../ui/Row';
import { Notice, Trouble } from '../../ui/Screen';
import { Sheet } from '../../ui/Sheet';
import { Sky } from '../../ui/Sky';
import { space, TOUCH, useTheme } from '../../ui/theme';

const REFRESH_MS = 2_000;
const NEAR_END = 120;

export default function RoomScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <RoomView key={id} id={id} />;
}

function RoomView({ id }: { id: string }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const client = useClient();
  const load = useCallback(() => client.room(id), [client, id]);
  const { data: room, error, reload } = useResource(load, REFRESH_MS);
  const { busy, problem, act, decide, settle } = useActions(reload);
  const draft = useMemo(() => createRoomSend({ client, roomId: id, drafts: connection.drafts }), [client, id]);
  const { text, isSending, problem: sendProblem } = useStore(draft.store);
  const { saving } = useStore(connection.drafts.store);
  const { reach } = useStore(connection.store);
  const list = useRef<FlatList>(null);
  const isNearEnd = useRef(true);
  const isDragged = useRef(false);
  const [bannerHeight, setBannerHeight] = useState(0);
  const [choosing, setChoosing] = useState(false);

  const isOffline = reach.status === 'offline';
  const top = insets.top + TOUCH + space.l;
  const listTop = isOffline ? top + bannerHeight + space.s : top;
  const working = room ? workingText(room) : null;
  const leave = () => (router.canGoBack() ? router.back() : router.replace('/'));
  const shownProblem = sendProblem ?? problem;

  const send = async () => {
    isNearEnd.current = true;
    if (await draft.send()) await reload();
  };
  const remove = async () => {
    try {
      await client.removeRoom(id);
      haptics.good();
      leave();
    } catch (failure) {
      haptics.bad();
      Alert.alert('Could not delete it', problemText(failure));
    }
  };
  const confirmRemove = () =>
    Alert.alert(`Delete ${room?.title ?? 'this room'}?`, 'This deletes its messages and stops the Bots in it. You cannot undo this.', [
      { text: 'Keep', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void remove() },
    ]);
  const nameOf = (agentId: string) => room?.members.find((member) => member.id === agentId)?.name ?? 'A Bot';
  const seatOf = (sessionId: string) => room?.members.find((member) => member.sessionId === sessionId);
  const mode = room?.speakerId ? nameOf(room.speakerId) + ' speaks' : room?.replyMode === 'everyone' ? 'Everyone' : room?.replyMode === 'auto' ? 'Auto' : null;
  const choose = (choice: ReplyChoice) => {
    setChoosing(false);
    void act('replies', () => client.setRoomReplies(id, choice));
  };

  return (
    <Sky>
      <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={space.s - insets.bottom} style={styles.fill}>
        <FlatList
          ref={list}
          data={room?.messages ?? []}
          keyExtractor={(message) => message.id}
          renderItem={({ item }) => <MessageRow message={item} />}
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
          onContentSizeChange={() => isNearEnd.current && list.current?.scrollToEnd({ animated: false })}
          onLayout={() => isNearEnd.current && list.current?.scrollToEnd({ animated: false })}
          ListEmptyComponent={
            room ? (
              <Notice icon="person.3" title="Nothing said yet" text={room.replyMode === 'auto' ? 'The Bots decide who should respond. Tap a name to ask that Bot directly.' : 'Send a message to the room or tap a name to ask that Bot directly.'} />
            ) : error ? (
              <Trouble error={error} onRetry={() => void reload()} />
            ) : (
              <ActivityIndicator color={theme.textSoft} style={styles.loading} />
            )
          }
          ListFooterComponent={
            room && room.approvals.length + room.cards.length > 0 ? (
              <View style={styles.approvals}>
                {room.cards.map((card) => (
                  <View key={`${card.sessionId}:${card.callId}`} style={styles.approval}>
                    <Label variant="small" color="textSoft" numberOfLines={1}>
                      {`${seatOf(card.sessionId)?.name ?? 'A Bot'} asks`}
                    </Label>
                    <WaitingCardView card={card} isBusy={(seatOf(card.sessionId)?.status ?? 'idle') !== 'idle' || busy.includes(card.callId)} onSettle={settle} />
                  </View>
                ))}
                {room.approvals.map((approval) => (
                  <View key={approval.callId} style={styles.approval}>
                    <Label variant="small" color="textSoft" numberOfLines={1}>
                      {`${nameOf(approval.agentId)} asks`}
                    </Label>
                    <ApprovalCard call={callOf(approval)} isDeciding={busy.includes(approval.callId)} onDecide={(callId, decision) => decide(approval.sessionId, callId, decision)} />
                  </View>
                ))}
              </View>
            ) : undefined
          }
        />

        {shownProblem !== null && (
          <View accessibilityRole="alert" style={[styles.problem, { backgroundColor: theme.dangerFill }]}>
            <Label variant="small" color="danger">
              {shownProblem}
            </Label>
          </View>
        )}
        {working !== null && (
          <View style={styles.dock}>
            <Glass style={styles.working}>
              <ActivityIndicator size="small" color={theme.accent} />
              <Label variant="small" color="textSoft" numberOfLines={2} style={styles.grow} accessibilityLiveRegion="polite">
                {working}
              </Label>
              <Button
                label={busy.includes('stop') ? 'Stopping' : 'Stop'}
                icon="stop.fill"
                kind="stop"
                feel="stop"
                isBusy={busy.includes('stop')}
                onPress={() => void act('stop', () => client.stopRoom(id))}
                style={styles.stop}
              />
            </Glass>
          </View>
        )}
        {room && <SubagentPills workers={room.subagents} onChanged={reload} />}
        <RoomComposer text={text} onChangeText={draft.type} onMention={draft.mention} onSend={() => void send()} isSending={isSending} members={room?.members ?? []} saved={draftStatus(saving, text !== '')} isSaveFailing={saving === 'failed'} />
        <View style={{ height: Math.max(insets.bottom, space.m) }} />
      </KeyboardAvoidingView>

      <View style={[styles.head, { top: insets.top + space.xs }]} pointerEvents="box-none">
        <IconButton icon="chevron.left" label="Back" onPress={leave} />
        <Glass style={styles.name}>
          <Label variant="strong" numberOfLines={1}>
            {room?.title ?? 'Room'}
          </Label>
          {room && (
            <Label variant="small" color="textSoft" numberOfLines={1}>
              {mode && `${mode} · `}{room.members.map((member) => member.name).join(', ')}
            </Label>
          )}
        </Glass>
        {room?.replyMode && <IconButton icon="person.3" label="Who replies" disabled={busy.includes('replies')} onPress={() => setChoosing(true)} />}
        <IconButton icon="trash" label="Delete room" disabled={!room} onPress={confirmRemove} />
      </View>
      {room && choosing && (
        <Sheet title="Who replies" isOpen onClose={() => setChoosing(false)}>
          <Card>
            <Row title="Auto" detail="The Bots decide who should respond." isPicked={room.replyMode === 'auto'} onPress={() => choose({ replyMode: 'auto' })} />
            <Row title="Everyone" detail="Each Bot replies separately." isPicked={room.replyMode === 'everyone'} onPress={() => choose({ replyMode: 'everyone' })} />
          </Card>
          <Card>
            <Label variant="strong">Speaker</Label>
            <Label color="textSoft">Choose one Bot to combine everyone’s answers.</Label>
            {room.members.map((member) => (
              <Row key={member.id} title={member.name} isPicked={room.speakerId === member.id} onPress={() => choose({ replyMode: 'speaker', speaker: member.id })} />
            ))}
          </Card>
          <Label color="textSoft">Use @ in any mode to ask a Bot directly.</Label>
        </Sheet>
      )}
      {isOffline && (
        <View style={[styles.banner, { top }]} onLayout={({ nativeEvent }) => setBannerHeight(nativeEvent.layout.height)}>
          <OfflineBanner reach={reach} onRetry={connection.reconnect} />
        </View>
      )}
    </Sky>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  list: { flexGrow: 1, gap: space.l, padding: space.l, width: '100%', maxWidth: 768, alignSelf: 'center' },
  loading: { marginTop: 80 },
  approvals: { gap: space.m },
  approval: { gap: space.xs },
  head: { position: 'absolute', left: space.m, right: space.m, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.s },
  banner: { position: 'absolute', left: space.m, right: space.m },
  name: { flexShrink: 1, minHeight: TOUCH, paddingHorizontal: space.l, justifyContent: 'center', alignItems: 'center' },
  problem: { marginHorizontal: space.m, padding: space.m, borderRadius: 16, borderCurve: 'continuous' },
  dock: { paddingHorizontal: space.m, paddingTop: space.s },
  working: { flexDirection: 'row', alignItems: 'center', gap: space.m, paddingLeft: space.l, paddingRight: 6, paddingVertical: 6 },
  grow: { flex: 1 },
  stop: { minHeight: TOUCH, paddingHorizontal: 20 },
});
