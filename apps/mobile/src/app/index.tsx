import { useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { BotListRow } from '../bots/BotListRow';
import { findRows, type BotRow } from '../bots/list';
import { usePalette } from '../bots/palette';
import { useBotRows } from '../bots/use-bot-rows';
import { initialOf } from '../rooms/room';
import { connection, useClient } from '../state/app';
import { titleFrom } from '../state/chat';
import { NEW_CHAT } from '../state/connection';
import { markSeen } from '../state/keep';
import { useStore } from '../state/use-store';
import { choose } from '../ui/choose';
import { haptics } from '../ui/haptics';
import { Icon, type IconName } from '../ui/Icon';
import { KeyboardRoom } from '../ui/KeyboardRoom';
import { OfflineBanner } from '../ui/OfflineBanner';
import { Trouble } from '../ui/Screen';
import { TOUCH } from '../ui/theme';

function HeadButton({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  const { accent } = usePalette();
  const press = () => {
    haptics.tap();
    onPress();
  };
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={press} style={({ pressed }) => [styles.headButton, pressed && styles.pressed]}>
      <Icon name={icon} size={22} color={accent} />
    </Pressable>
  );
}

function FootRow({ title, detail, onPress, children }: { title: string; detail: string; onPress: () => void; children: ReactNode }) {
  const colors = usePalette();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${title}, ${detail}`} onPress={onPress} style={({ pressed }) => [styles.foot, { borderColor: colors.line }, pressed && styles.pressed]}>
      <View style={[styles.footMark, { backgroundColor: colors.accent }]}>{children}</View>
      <View style={styles.fill}>
        <Text style={[styles.footTitle, { color: colors.text }]} numberOfLines={1}>{title}</Text>
        <Text style={[styles.footDetail, { color: colors.textSoft }]}>{detail}</Text>
      </View>
    </Pressable>
  );
}

const startsOf = (email: string): string => email.split('@')[0]!.split(/[._-]+/).filter(Boolean).slice(0, 2).map(initialOf).join('') || '?';

export default function Bots() {
  const router = useRouter();
  const client = useClient();
  const colors = usePalette();
  const { rows, chats, error, reload, isLoaded, others, canCreateRoom } = useBotRows();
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
  const more = [
    ...(client.account ? [['New Bot', () => router.push('/bot/new')] as const] : []),
    ...(canCreateRoom ? [['New room', () => router.push('/room/new')] as const] : []),
  ];
  const create = () => {
    if (more.length === 0) return openChat('new');
    const all = [['New chat', () => openChat('new')] as const, ...more];
    choose({ options: [...all.map(([name]) => name), 'Cancel'], onPick: (index) => all[index]![1]() });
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
              <HeadButton icon="gearshape" label="Settings" onPress={() => router.push('/settings')} />
              <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>Bots</Text>
              <HeadButton icon="plus" label={more.length ? 'New' : 'New chat'} onPress={create} />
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
              ListFooterComponent={
                <View style={styles.feet}>
                  {others > 0 && (
                    <FootRow title="Other chats" detail={`${others} without a bot`} onPress={() => router.push('/chats')}>
                      <Icon name="bubble.left" size={17} color="#FFFFFF" />
                    </FootRow>
                  )}
                  <FootRow title={client.account?.email ?? 'This computer'} detail="Settings" onPress={() => router.push('/settings')}>
                    <Text style={styles.starts}>{startsOf(client.account?.email ?? 'S')}</Text>
                  </FootRow>
                </View>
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
  head: { flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingHorizontal: 8, gap: 4 },
  headButton: { width: TOUCH, height: TOUCH, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.6 },
  title: { flex: 1, fontSize: 22, fontWeight: '700', letterSpacing: -0.3 },
  list: { paddingBottom: 48, width: '100%', maxWidth: 720, alignSelf: 'center' },
  top: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 10, gap: 12 },
  search: { height: TOUCH, borderRadius: 12, borderCurve: 'continuous', paddingHorizontal: 14, paddingVertical: 0, fontSize: 17 },
  empty: { textAlign: 'center', marginTop: 40, fontSize: 16 },
  feet: { marginTop: 18 },
  foot: { marginHorizontal: 16, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: 12 },
  footMark: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  starts: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },
  footTitle: { fontSize: 16, fontWeight: '600' },
  footDetail: { fontSize: 13 },
});
