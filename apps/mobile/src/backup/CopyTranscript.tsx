import { useMemo } from 'react';
import { StyleSheet } from 'react-native';
import { Capped } from '../ui/Capped';
import { Card } from '../ui/Glass';
import { LongMarkdown, LongText } from '../ui/LongText';
import type { Conversation } from './items';
import { entryOf, type Entry, type Line, type Part } from './transcript';

const ENTRIES = 100;

function ListLine({ text, isDone, output }: Line) {
  return (
    <>
      <LongText text={`${isDone === undefined ? '•' : isDone ? '✓' : '○'} ${text}`} />
      {output && <LongText variant="mono" text={output} />}
    </>
  );
}

function PartView({ part }: { part: Part }) {
  switch (part.kind) {
    case 'markdown':
      return <LongMarkdown text={part.text} />;
    case 'quote':
      return <LongText color="textSoft" text={part.text} />;
    case 'code':
      return <LongText variant="mono" text={part.text} />;
    case 'status':
      return <LongText variant="small" color="textSoft" text={part.text} />;
    case 'text':
      return <LongText text={part.text} />;
    case 'list':
      return part.lines.map((line, index) => <ListLine key={index} {...line} />);
  }
}

function EntryView({ entry }: { entry: Entry }) {
  if (entry.kind === 'aside') {
    return <LongText variant="small" color="textFaint" style={styles.aside} text={entry.text} />;
  }
  return (
    <Card>
      <LongText variant="strong" color={entry.from === 'user' ? 'accent' : 'text'} text={entry.heading} />
      {entry.parts.map((part, index) => (
        <PartView key={index} part={part} />
      ))}
    </Card>
  );
}

export function CopyTranscript({ bot, items }: Conversation) {
  const entries = useMemo(() => items.map((item) => entryOf(item, bot.name)), [bot, items]);
  return (
    <Capped items={entries} step={ENTRIES}>
      {(shown) => shown.map((entry, index) => <EntryView key={index} entry={entry} />)}
    </Capped>
  );
}

const styles = StyleSheet.create({
  aside: { textAlign: 'center' },
});
