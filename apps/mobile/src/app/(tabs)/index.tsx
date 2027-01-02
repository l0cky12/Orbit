import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { BotListRow } from '../../bots/BotListRow';
import { findRows, type BotRow } from '../../bots/list';
import { usePalette } from '../../bots/palette';
import { useSharedBotRows } from '../../bots/use-bot-rows';
import { connection, useClient } from '../../state/app';
import { titleFrom } from '../../state/chat';
import { NEW_CHAT } from '../../state/connection';
import { markSeen } from '../../state/keep';
import { useStore } from '../../state/use-store';
import { choose } from '../../ui/choose';
import { haptics } from '../../ui/haptics';
import { KeyboardRoom } from '../../ui/KeyboardRoom';
import { OfflineBanner } from '../../ui/OfflineBanner';
import { Trouble } from '../../ui/Screen';
import { TOUCH } from '../../ui/theme';

export default function Chat() {
  const router = useRouter();
  const client = useClient();
  const colors = usePalette();
  const { rows, chats, error, reload, isLoaded, canCreateRoom } = useSharedBotRows();
  const { reach } = useStore(connection.store);
  const { byChat: unsent } = useStore(connection.unsent.store);
  const { byChat: drafts } = useStore(connection.drafts.store);
  const [query, setQuery] = useState('');
  const [isRefreshing, setRefreshing] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const opened = useRef<string | null>(null);

  // The first answer after a visit to a chat covers everything that the visit showed.
  useEffect(() => {
    const chat = chats.find(({ id }) => id === opened.current);
    if (!chat) return;
    opened.current = null;
    markSeen({ [chat.id]: chat.lastSeq });
  }, [chats]);

  const wasOffline = useRef(false);
  useEffect(() => {
    if (reach.status === 'online' && wasOffline.current) void reload();
    wasOffline.current = reach.status === 'offline';
  }, [reach.status, reload]);

  const openChat = (id: string) => router.push({ pathname: '/chat/[id]', params: { id } });
  const open = ({ key, kind, id }: BotRow) => {
    setPicked(key);
    if (kind === 'room') return router.push({ pathname: '/room/[id]', params: { id } });
    opened.current = id;
    openChat(id);
  };
  // A computer that the phone reaches directly cannot make Bots from here, so a new chat is the only way to start.
  const starts = [
    client.account ? (['New Bot', () => router.push('/bot/new')] as const) : (['New chat', () => openChat('new')] as const),
    ...(canCreateRoom ? [['New room', () => router.push('/room/new')] as const] : []),
  ];
  const create = () => {
    haptics.tap();
    if (starts.length === 1) return starts[0]![1]();
    choose({ options: [...starts.map(([name]) => name), 'Cancel'], onPick: (index) => starts[index]![1]() });
  };
  const refresh = async () => {
    setRefreshing(true);
    await reload();
    setRefreshing(false);
  };

  const unsentNew = unsent[NEW_CHAT] ?? drafts[NEW_CHAT];
  const waiting: BotRow[] = unsentNew
    ? [{ key: 'new', kind: 'chat', id: 'new', name: 'New chat', faces: [{ color: 'grey', shape: 'pebble', photo: undefined, spare: 0 }], status: NEW_CHAT in unsent ? 'Not sent' : 'Draft', preview: titleFrom(unsentNew.text), at: null, isUnread: false, isPinned: false, isHidden: false }]
    : [];
  const shown = findRows([...waiting, ...rows], query);
  const isOnline = reach.status === 'online';

  return (
    <SafeAreaProvider>
      <View style={[styles.fill, { backgroundColor: colors.background }]}>
        <KeyboardRoom>
          <SafeAreaView edges={['top']} style={styles.fill}>
            <View style={styles.head}>
              <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>Chat</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={starts.length === 1 ? starts[0]![0] : 'New'} onPress={create} style={({ pressed }) => [styles.headButton, pressed && styles.pressed]}>
                <Text style={[styles.headText, { color: colors.accentText }]}>New</Text>
              </Pressable>
            </View>
            <FlatList
              data={shown}
              keyExtractor={({ key }) => key}
              automaticallyAdjustKeyboardInsets
              keyboardDismissMode="on-drag"
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.list}
              refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={() => void refresh()} tintColor={colors.textSoft} />}
              ListHeaderComponent={
                <View style={styles.top}>
                  <TextInput
                    accessibilityLabel="Search"
                    value={query}
                    onChangeText={setQuery}
                    placeholder="Search"
                    placeholderTextColor={colors.textFaint}
                    selectionColor={colors.accent}
                    autoCorrect={false}
                    autoCapitalize="none"
                    clearButtonMode="while-editing"
                    style={[styles.search, { backgroundColor: colors.field, color: colors.text }]}
                  />
                  {reach.status === 'offline' && <OfflineBanner reach={reach} onRetry={connection.reconnect} />}
                  {error && isOnline ? <Trouble error={error} onRetry={() => void reload()} /> : null}
                </View>
              }
              renderItem={({ item }) => <BotListRow row={item} isPicked={item.key === picked} onPress={() => open(item)} />}
              ListEmptyComponent={
                isLoaded || query ? (
                  <Text style={[styles.empty, { color: colors.textSoft }]}>{query ? 'No bots match that search.' : 'No chats yet'}</Text>
                ) : error || !isOnline ? undefined : (
                  <Text style={[styles.empty, { color: colors.textSoft }]}>Loading your bots…</Text>
                )
              }
            />
          </SafeAreaView>
        </KeyboardRoom>
      </View>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  head: { flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingLeft: 16, paddingRight: 4, gap: 4 },
  headButton: { minWidth: TOUCH, minHeight: TOUCH, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' },
  headText: { fontSize: 17, fontWeight: '600' },
  pressed: { opacity: 0.6 },
  title: { flex: 1, fontSize: 22, fontWeight: '700', letterSpacing: -0.3 },
  list: { paddingBottom: 24, width: '100%', maxWidth: 720, alignSelf: 'center' },
  top: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 10, gap: 12 },
  search: { height: TOUCH, borderRadius: 12, borderCurve: 'continuous', paddingHorizontal: 14, paddingVertical: 0, fontSize: 17 },
  empty: { textAlign: 'center', marginTop: 40, fontSize: 16 },
});
