import { useCallback, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusedEffect } from './use-focused-effect';

export type Resource<T> = { data: T | undefined; error: unknown; isRefreshing: boolean; reload(): Promise<void>; refresh(): Promise<void>; replace(data: T): void };

/** Loads when the screen comes into view and then every `everyMs` while it stays there. `load` must be stable. A poll waits for the one before it, otherwise a slow failure would never show. */
export function useResource<T>(load: () => Promise<T>, everyMs = 0): Resource<T> {
  const [state, setState] = useState<{ from: typeof load; data: T | undefined; error: unknown }>({ from: load, data: undefined, error: null });
  const [isRefreshing, setRefreshing] = useState(false);
  const latest = useRef(0);
  const pending = useRef(0);

  const reload = useCallback(async () => {
    const turn = (latest.current += 1);
    pending.current += 1;
    try {
      const data = await load();
      if (turn === latest.current) setState({ from: load, data, error: null });
    } catch (error) {
      if (turn === latest.current) setState((before) => ({ from: load, data: before.from === load ? before.data : undefined, error }));
    } finally {
      pending.current -= 1;
    }
  }, [load]);

  /** For the answer to a save. A load that began before it cannot bring the old data back. */
  const replace = useCallback(
    (data: T) => {
      latest.current += 1;
      setState({ from: load, data, error: null });
    },
    [load],
  );

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await reload();
    setRefreshing(false);
  }, [reload]);

  useFocusedEffect(
    useCallback(() => {
      void reload();
      const timer = everyMs > 0 ? setInterval(() => AppState.currentState === 'active' && pending.current === 0 && void reload(), everyMs) : undefined;
      const watching = AppState.addEventListener('change', (next) => next === 'active' && void reload());
      return () => {
        clearInterval(timer);
        watching.remove();
      };
    }, [reload, everyMs]),
  );

  const isCurrent = state.from === load;
  return { data: isCurrent ? state.data : undefined, error: isCurrent ? state.error : null, isRefreshing, reload, refresh, replace };
}
