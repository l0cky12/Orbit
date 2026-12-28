import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useState } from 'react';
import { AccessibilityInfo, ActionSheetIOS } from 'react-native';
import type { Chat } from '../state/chat';
import { haptics } from '../ui/haptics';
import { actionsOf, resendTextOf } from './message-actions';

const NOTICE_MS = 3_000;

export function useMessageMenu(chat: Chat, onSent: () => void) {
  const [notice, setNotice] = useState<{ text: string } | null>(null);
  useEffect(() => {
    if (!notice) return;
    AccessibilityInfo.announceForAccessibility(notice.text);
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const openMenu = useCallback(
    (entryId: string) => {
      const actions = actionsOf(chat.store.get(), entryId);
      if (actions.length === 0) return;
      const entry = chat.store.get().transcript.entries.find(item => item.id === entryId);
      const quote = entry && (entry.kind === 'user' || entry.kind === 'assistant') && /^e\d+$/.test(entryId) ? entry.text : null;
      haptics.light();
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: [...actions.map(({ label }) => label), ...(quote ? ['Reply'] : []), 'Cancel'],
          cancelButtonIndex: actions.length + (quote ? 1 : 0),
          disabledButtonIndices: actions.flatMap((action, index) => (action.kind === 'send' && action.isDisabled ? [index] : [])),
        },
        (picked) => {
          if (quote && picked === actions.length) return chat.reply(entryId, quote);
          const action = actions[picked];
          if (action?.kind === 'copy') {
            Clipboard.setStringAsync(action.text).then(
              () => setNotice({ text: action.done }),
              () => setNotice({ text: 'Could not copy it' }),
            );
          } else if (action?.kind === 'stop') {
            void chat.stop(action.turnId);
          } else if (action?.kind === 'send') {
            const text = resendTextOf(chat.store.get(), entryId);
            if (text === null) return setNotice({ text: 'Not sent, because the chat changed' });
            onSent();
            void chat.send(text);
          }
        },
      );
    },
    [chat, onSent],
  );

  return { openMenu, notice: notice?.text ?? null };
}
