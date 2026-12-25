import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Linking, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { useClient } from '../state/app';
import type { Transcript } from '../state/transcript';
import { useResource } from '../state/use-resource';
import { IconButton } from '../ui/Button';
import { Label } from '../ui/Label';
import { Trouble } from '../ui/Screen';
import { space, useTheme } from '../ui/theme';
import { writtenPage } from './calls';
import { PageMenu } from './PageMenu';
import { routeOf } from './schema';
import { closePage, setFull, useViewer } from './viewer';

/** Enough room for a chat and a Page next to each other: an iPad, or an iPhone on its side. */
const SIDE_BY_SIDE_WIDTH = 700;

const newestVersion = ({ entries }: Transcript, id: string) =>
  entries.reduce((newest, entry) => {
    const page = entry.kind === 'call' ? writtenPage(entry)?.page : undefined;
    return page?.id === id ? Math.max(newest, page.version) : newest;
  }, 0);

function Document({ html }: { html: string }) {
  const { isDark } = useTheme();
  return (
    <WebView
      testID="page-document"
      source={{ html, baseUrl: 'about:blank' }}
      javaScriptEnabled={false}
      incognito
      allowFileAccess={false}
      allowsLinkPreview={false}
      originWhitelist={['*']}
      onShouldStartLoadWithRequest={({ url }) => {
        const route = routeOf(url);
        if (route === 'browser') void Linking.openURL(url).catch(() => {});
        return route === 'show';
      }}
      style={[styles.fill, { backgroundColor: isDark ? '#121212' : '#fcfcfc' }]}
    />
  );
}

type DockProps = { id: string; isFull: boolean; isWide: boolean; newest: number };

function Dock({ id, isFull, isWide, newest }: DockProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const client = useClient();
  const [version, setVersion] = useState<number | null>(null);
  const [isMenuOpen, setMenuOpen] = useState(false);
  const look = theme.isDark ? 'dark' : 'light';
  const { data: page, error, reload } = useResource(useCallback(() => client.page(id, version, look), [client, id, version, look]));
  useEffect(() => {
    if (newest > 0) void reload();
  }, [newest, reload]);

  const place = isFull ? styles.full : isWide ? styles.beside : styles.below;
  return (
    <View style={[place, { backgroundColor: theme.isDark ? '#121212' : '#fcfcfc', borderColor: theme.glassEdge, paddingTop: isFull || isWide ? insets.top : 0 }]}>
      <View style={styles.head}>
        <IconButton icon="xmark" label="Close Page" onPress={closePage} />
        <View style={styles.words}>
          <Label variant="strong" numberOfLines={1}>
            {page?.title ?? 'Page'}
          </Label>
          {page && (
            <Label variant="small" color="textSoft">
              {`Version ${page.version}`}
            </Label>
          )}
        </View>
        <IconButton icon="ellipsis" label="History, copy and share" disabled={!page} onPress={() => setMenuOpen(true)} />
        <IconButton icon={isFull ? (isWide ? 'rectangle.split.2x1' : 'rectangle.split.1x2') : 'arrow.up.left.and.arrow.down.right'} label={isFull ? 'Show beside chat' : 'Full screen'} onPress={() => setFull(!isFull)} />
      </View>
      {page && page.version < page.latest && (
        <Pressable accessibilityRole="button" onPress={() => setVersion(null)} style={[styles.old, { backgroundColor: theme.warnFill }]}>
          <Label variant="small" color="warn">{`This is version ${page.version} of ${page.latest}. Show the latest`}</Label>
        </Pressable>
      )}
      {page ? <Document html={page.html} /> : error ? <Trouble error={error} onRetry={() => void reload()} /> : <ActivityIndicator color={theme.textSoft} style={styles.fill} />}
      {page && <PageMenu page={page} isOpen={isMenuOpen} onClose={() => setMenuOpen(false)} onPickVersion={setVersion} onChanged={() => void reload()} />}
    </View>
  );
}

/** Shows a chat, and the open Page beside it, below it, or over it. The chat keeps working next to a Page. */
export function PageSplit({ transcript, children }: { transcript: Transcript; children: ReactNode }) {
  const { id, isFull } = useViewer();
  const isWide = useWindowDimensions().width >= SIDE_BY_SIDE_WIDTH;
  useEffect(() => closePage, []);
  return (
    <View style={[styles.fill, isWide && styles.row]}>
      <View style={styles.fill}>{children}</View>
      {id !== null && <Dock key={id} id={id} isFull={isFull} isWide={isWide} newest={newestVersion(transcript, id)} />}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: 'row' },
  beside: { flex: 1.2, borderLeftWidth: StyleSheet.hairlineWidth },
  below: { flex: 1.4, borderTopWidth: StyleSheet.hairlineWidth, borderTopLeftRadius: 24, borderTopRightRadius: 24, borderCurve: 'continuous', overflow: 'hidden' },
  full: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.s, padding: space.m },
  words: { flex: 1 },
  old: { marginHorizontal: space.m, marginBottom: space.s, padding: space.m, borderRadius: 14 },
});
