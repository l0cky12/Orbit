import { memo, useMemo } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { parseMarkdown, type Block, type Span } from '../lib/markdown';
import { Label, type LabelProps } from './Label';
import { space, useTheme } from './theme';

type Hold = { onLongPress?: (() => void) | undefined };

function Spans({ spans, onLongPress, ...rest }: Omit<LabelProps, 'onLongPress'> & Hold & { spans: Span[] }) {
  const theme = useTheme();
  const look = {
    strong: { fontWeight: '700' },
    emphasis: { fontStyle: 'italic' },
    strike: { textDecorationLine: 'line-through' },
    code: { fontFamily: 'Menlo', fontSize: 14, backgroundColor: theme.code },
  } as const;
  return (
    <Label selectable={!onLongPress} {...rest}>
      {spans.map(({ text, style, href }, index) =>
        href ? (
          <Label key={index} accessibilityRole="link" color="accent" style={styles.link} onPress={() => void Linking.openURL(href).catch(() => {})} onLongPress={onLongPress}>
            {text}
          </Label>
        ) : (
          <Label key={index} {...rest} style={[rest.style, style && look[style]]}>
            {text}
          </Label>
        ),
      )}
    </Label>
  );
}

function MarkdownBlock({ block, onLongPress }: Hold & { block: Block }) {
  const theme = useTheme();
  switch (block.kind) {
    case 'heading':
      return <Spans variant="heading" spans={block.spans} accessibilityRole="header" onLongPress={onLongPress} />;
    case 'paragraph':
      return <Spans spans={block.spans} onLongPress={onLongPress} />;
    case 'quote':
      return (
        <View style={[styles.quote, { borderColor: theme.accent }]}>
          <Spans color="textSoft" spans={block.spans} onLongPress={onLongPress} />
        </View>
      );
    case 'item':
      return (
        <View style={[styles.item, { paddingLeft: block.depth * space.l }]}>
          <Label color="textSoft">{block.marker}</Label>
          <Spans spans={block.spans} style={styles.itemText} onLongPress={onLongPress} />
        </View>
      );
    case 'code':
      return <CodeBox text={block.text} title={block.language} isSelectable={!onLongPress} />;
    case 'rule':
      return <View style={[styles.rule, { backgroundColor: theme.glassEdge }]} />;
    default:
      return block satisfies never;
  }
}

export function CodeBox({ text, title, isSelectable = true }: { text: string; title?: string; isSelectable?: boolean }) {
  const theme = useTheme();
  return (
    <View style={[styles.code, { backgroundColor: theme.code, borderColor: theme.glassEdge }]}>
      {title ? (
        <Label variant="small" color="textFaint">
          {title}
        </Label>
      ) : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <Label variant="mono" selectable={isSelectable}>
          {text}
        </Label>
      </ScrollView>
    </View>
  );
}

/** `onLongPress` replaces the Copy bubble that iOS shows on each paragraph. */
export const Markdown = memo(function Markdown({ text, onLongPress }: Hold & { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <Pressable accessible={false} disabled={!onLongPress} onLongPress={onLongPress} style={styles.blocks}>
      {blocks.map((block, index) => (
        <MarkdownBlock key={index} block={block} onLongPress={onLongPress} />
      ))}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  blocks: { gap: 10 },
  link: { textDecorationLine: 'underline' },
  quote: { borderLeftWidth: 3, paddingLeft: space.m },
  item: { flexDirection: 'row', gap: space.s },
  itemText: { flex: 1 },
  code: { borderRadius: 14, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth, padding: space.m, gap: 6 },
  rule: { height: StyleSheet.hairlineWidth },
});
