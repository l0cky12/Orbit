import { Image, StyleSheet, View } from 'react-native';
import { isRounded, type Face } from './list';
import { toneOf } from './palette';

function OneFace({ face: { color, shape, photo, spare }, size }: { face: Face; size: number }) {
  const borderRadius = isRounded(shape) ? size * 0.28 : size / 2;
  if (photo) return <Image source={{ uri: photo }} style={{ width: size, height: size, borderRadius }} />;
  const eye = Math.max(3, size * 0.1);
  const eyeStyle = { width: eye, height: eye, borderRadius: eye / 2, backgroundColor: '#1A1917' };
  return (
    <View style={[styles.face, color === 'white' && styles.edge, { width: size, height: size, borderRadius, backgroundColor: toneOf(color, spare), gap: size * 0.16 }]}>
      <View style={eyeStyle} />
      <View style={eyeStyle} />
    </View>
  );
}

/** One face for a Bot, and two that overlap for a room. */
export function BotAvatar({ faces: [first, second], size = 44 }: { faces: readonly Face[]; size?: number }) {
  if (!first) return <View style={{ width: size, height: size }} />;
  if (!second) return <OneFace face={first} size={size} />;
  return (
    <View style={{ width: size, height: size }}>
      <View style={[styles.back, { top: size * 0.22 }]}><OneFace face={first} size={size * 0.72} /></View>
      <View style={styles.front}><OneFace face={second} size={size * 0.72} /></View>
    </View>
  );
}

const styles = StyleSheet.create({
  face: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  edge: { borderWidth: 1, borderColor: '#00000026' },
  back: { position: 'absolute', left: 0 },
  front: { position: 'absolute', right: 0, top: 0 },
});
