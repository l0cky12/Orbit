import { useSyncExternalStore } from "react";

export interface Store<T> {
  get(): T;
  set(patch: Partial<T>): void;
  subscribe(listener: () => void): () => void;
}

export function createStore<T extends object>(initial: T): Store<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(patch) {
      value = { ...value, ...patch };
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** `select` must return a value that is already in the store, because a fresh object on each call never settles. */
export const useStore = <T, S>(store: Pick<Store<T>, "get" | "subscribe">, select: (value: T) => S): S => {
  const read = () => select(store.get());
  return useSyncExternalStore(store.subscribe, read, read);
};
