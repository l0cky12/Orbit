import { memo } from 'react';
import { StyleSheet } from 'react-native';
import { UserBubble } from '../chat/EntryRow';
import { Label } from '../ui/Label';
import type { RoomMessage } from './schema';
import { TeammateMessage } from './TeammateMessage';

export const MessageRow = memo(function MessageRow({ message }: { message: RoomMessage }) {
  switch (message.kind) {
    case 'user':
      return <UserBubble text={message.text} />;
    case 'agent':
      return <TeammateMessage name={message.authorName} text={message.text} tintKey={message.authorId ?? message.authorName} />;
    case 'note':
      return (
        <Label variant="small" color="textFaint" selectable style={styles.note}>
          {message.text}
        </Label>
      );
    default:
      return message.kind satisfies never;
  }
});

const styles = StyleSheet.create({ note: { textAlign: 'center' } });
