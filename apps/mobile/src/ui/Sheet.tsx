import type { ReactNode } from 'react';
import { Modal, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { IS_ANDROID } from '../lib/phone';
import { IconButton } from './Button';
import { KeyboardRoom } from './KeyboardRoom';
import { Label } from './Label';
import { Sky } from './Sky';
import { space } from './theme';

type SheetProps = { title: string; isOpen: boolean; onClose: () => void; canSwipeAway?: boolean; children: ReactNode };

export function Sheet({ title, isOpen, onClose, canSwipeAway = true, children }: SheetProps) {
  return (
    <Modal visible={isOpen} animationType="slide" statusBarTranslucent navigationBarTranslucent presentationStyle="pageSheet" allowSwipeDismissal={canSwipeAway} onRequestClose={onClose}>
      <SafeAreaProvider>
        <Sky>
          <KeyboardRoom>
          {/* A sheet on Android fills the screen, so its head starts below the status bar. */}
          <SafeAreaView edges={IS_ANDROID ? ['top'] : []} style={styles.head}>
            <Label variant="heading" accessibilityRole="header" style={styles.title}>
              {title}
            </Label>
            <IconButton icon="xmark" label="Close" onPress={onClose} />
          </SafeAreaView>
          <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
            <SafeAreaView edges={['bottom']} style={styles.list}>
              {children}
            </SafeAreaView>
          </ScrollView>
          </KeyboardRoom>
        </Sky>
      </SafeAreaProvider>
    </Modal>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: space.m, padding: space.l, paddingBottom: space.s },
  title: { flex: 1, fontSize: 22, lineHeight: 28 },
  content: { padding: space.l, paddingTop: space.s },
  list: { gap: space.m },
});
