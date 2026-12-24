import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { lastChoice, useClient } from '../state/app';
import { createChat } from '../state/chat';
import { callsOf } from '../state/transcript';
import { useFocusedEffect } from '../state/use-focused-effect';
import { useStore } from '../state/use-store';
import { haptics } from '../ui/haptics';

export function useChat(sessionId: string | null) {
  const client = useClient();
  const [chat] = useState(() => createChat({ client, sessionId, selection: lastChoice.get().selection }));
  const state = useStore(chat.store);

  useFocusedEffect(
    useCallback(() => {
      chat.resume();
      const watching = AppState.addEventListener('change', (next) => {
        if (next === 'active') chat.resume();
        if (next === 'background') chat.pause();
      });
      return () => {
        watching.remove();
        chat.pause();
      };
    }, [chat]),
  );

  const isLive = state.phase === 'ready';
  const isRunning = state.transcript.turnId !== null;
  const waiting = callsOf(state.transcript).filter((call) => call.state === 'needs_approval').length;
  const before = useRef({ isLive, isRunning, waiting });
  useEffect(() => {
    const last = before.current;
    before.current = { isLive, isRunning, waiting };
    if (!last.isLive || !isLive) return;
    if (waiting > last.waiting) haptics.attention();
    else if (last.isRunning && !isRunning) haptics.good();
  }, [isLive, isRunning, waiting]);

  return { chat, state };
}
