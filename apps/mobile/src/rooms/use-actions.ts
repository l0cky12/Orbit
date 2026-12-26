import { useState } from 'react';
import { problemText } from '../api/client';
import { useClient } from '../state/app';
import { haptics } from '../ui/haptics';

/** One action at a time per key. `onChanged` loads the screen again, so it shows what the action did. */
export function useActions(onChanged: () => Promise<void>) {
  const client = useClient();
  const [busy, setBusy] = useState<readonly string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);

  const act = async (key: string, work: () => Promise<unknown>): Promise<boolean> => {
    if (busy.includes(key)) return false;
    setBusy((before) => [...before, key]);
    setProblem(null);
    try {
      await work();
      haptics.good();
      await onChanged();
      return true;
    } catch (error) {
      haptics.bad();
      setProblem(problemText(error));
      return false;
    } finally {
      setBusy((before) => before.filter((other) => other !== key));
    }
  };
  const decide = (sessionId: string, callId: string, decision: 'approve' | 'deny') => void act(callId, () => client.decide(sessionId, callId, decision));
  const stopWorker = (id: string) => void act(id, () => client.stopSubagent(id));
  return { busy, problem, act, decide, stopWorker };
}
