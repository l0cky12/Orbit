import { Pressable, StyleSheet, Text, View } from 'react-native';
import { haptics } from '../ui/haptics';
import { BotAvatar } from './BotAvatar';
import { rowTime, type BotRow } from './list';
import { usePalette } from './palette';

export function BotListRow({ row, isPicked, onPress }: { row: BotRow; isPicked: boolean; onPress: () => void }) {
  const colors = usePalette();
  const { name, faces, status, preview, at, isUnread } = row;
  const time = at ? rowTime(at) : '';
  const isCalling = status === 'Needs you' || status === 'Not sent';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[name, status, preview, time, isUnread && 'New'].filter(Boolean).join(', ')}
      onPress={() => {
        haptics.tap();
        onPress();
      }}
      style={({ pressed }) => [styles.row, (isPicked || pressed) && { backgroundColor: colors.picked, borderColor: colors.pickedEdge }]}
    >
      <BotAvatar faces={faces} />
      <View style={styles.words}>
        <View style={styles.line}>
          <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>{name}</Text>
          <Text style={[styles.time, { color: colors.textFaint }]}>{time}</Text>
        </View>
        <Text style={[styles.status, { color: isCalling ? colors.accent : colors.textSoft }]}>{status}</Text>
        <View style={styles.line}>
          <Text style={[styles.preview, { color: colors.textSoft }]} numberOfLines={1}>{preview}</Text>
          {isUnread && <View style={[styles.unread, { backgroundColor: colors.accent }]} />}
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 10, marginHorizontal: 10, borderRadius: 16, borderCurve: 'continuous', borderWidth: 1, borderColor: 'transparent' },
  words: { flex: 1, gap: 2 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { flex: 1, fontSize: 17, fontWeight: '600' },
  time: { fontSize: 13 },
  status: { fontSize: 13, fontWeight: '500' },
  preview: { flex: 1, fontSize: 15 },
  unread: { width: 9, height: 9, borderRadius: 5 },
});
