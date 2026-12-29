import { randomUUID } from 'expo-crypto';
import { useCallback, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { problemText, type FollowUps } from '../api/client';
import type { Selection } from '../api/schema';
import { connection, useClient } from '../state/app';
import { enqueueDraftFollowUp } from '../state/chat-follow-ups';
import { useFocusedEffect } from '../state/use-focused-effect';

export function useFollowUps(sessionId: string | null, online: boolean) {
  const client = useClient();
  const drafts = connection.drafts;
  const [queue, setQueue] = useState<FollowUps | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const working = useRef(false);
  const revision = useRef(0);
  useFocusedEffect(useCallback(() => {
    if (!sessionId || !online) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read(id: string) {
      const before = revision.current;
      try {
        if (!working.current && AppState.currentState === 'active') {
          const fresh = await client.followUps(id);
          if (!stopped && before === revision.current) setQueue(fresh);
        }
      } catch {
        // The chat connection already reports outages.
      } finally {
        if (!stopped) timer = setTimeout(() => void read(id), 2500);
      }
    }
    void read(sessionId);
    return () => { stopped = true; clearTimeout(timer); };
  }, [client, online, sessionId]));

  async function change(work: (id: string) => Promise<FollowUps>) {
    if (working.current || !online || !sessionId || queue?.sessionId !== sessionId) return false;
    working.current = true;
    revision.current++;
    setBusy(true);
    setProblem(null);
    try {
      setQueue(await work(sessionId));
      return true;
    } catch (error) {
      setProblem(problemText(error));
      return false;
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  const enqueue = (selection: Selection | null) => change((id) => enqueueDraftFollowUp(client, drafts, id, selection, randomUUID));

  return {
    queue: queue?.sessionId === sessionId ? queue : null, busy, problem, enqueue,
    edit: (messageId: string, text: string, revision: string) => change((id) => client.editFollowUp(id, messageId, text, revision)),
    cancel: (messageId: string) => change((id) => client.cancelFollowUp(id, messageId)),
    setPaused: (paused: boolean) => change((id) => client.setFollowUpsPaused(id, paused)),
  };
}
