import type { ReactNode } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { problemText } from '../api/client';
import type { Resource } from '../state/use-resource';
import { Button } from './Button';
import { Card } from './Glass';
import { Icon, type IconName } from './Icon';
import { KeyboardRoom } from './KeyboardRoom';
import { Label } from './Label';
import { Sky } from './Sky';
import { space, useTheme } from './theme';

type ScreenProps = { title: string; children: ReactNode; lead?: ReactNode; action?: ReactNode; resource?: Pick<Resource<unknown>, 'isRefreshing' | 'refresh'> };

export function Screen({ title, children, lead, action, resource }: ScreenProps) {
  const { textSoft } = useTheme();
  return (
    <SafeAreaProvider>
      <Sky>
        <KeyboardRoom>
        {/* React Native scrolls a page that is under the status bar up by its height when the keyboard opens, so the page starts below it. */}
        <SafeAreaView edges={['top']} style={styles.fill}>
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            automaticallyAdjustKeyboardInsets
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.content}
            {...(resource && { refreshControl: <RefreshControl refreshing={resource.isRefreshing} onRefresh={() => void resource.refresh()} tintColor={textSoft} /> })}
          >
            <View style={styles.head}>
              {lead}
              <Label variant="title" accessibilityRole="header" style={styles.title}>
                {title}
              </Label>
              {action}
            </View>
            {children}
          </ScrollView>
        </SafeAreaView>
        </KeyboardRoom>
      </Sky>
    </SafeAreaProvider>
  );
}

export function Notice({ icon, title, text, children }: { icon: IconName; title: string; text?: string; children?: ReactNode }) {
  const { textSoft } = useTheme();
  return (
    <Card style={styles.notice}>
      <Icon name={icon} size={28} color={textSoft} />
      <Label variant="heading" style={styles.centered}>
        {title}
      </Label>
      {text && (
        <Label color="textSoft" style={styles.centered}>
          {text}
        </Label>
      )}
      {children}
    </Card>
  );
}

export function Trouble({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <Notice icon="wifi.exclamationmark" title="That did not work" text={problemText(error)}>
      <Button label="Try again" kind="soft" onPress={onRetry} />
    </Notice>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { padding: space.l, paddingBottom: space.xxl, gap: space.m, width: '100%', maxWidth: 720, alignSelf: 'center' },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.m, minHeight: 56 },
  title: { flex: 1 },
  notice: { alignItems: 'center', paddingVertical: space.xxl, gap: space.m },
  centered: { textAlign: 'center' },
});
