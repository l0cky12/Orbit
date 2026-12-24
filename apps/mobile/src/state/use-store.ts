import { useSyncExternalStore } from 'react';
import type { Store } from './store';

export const useStore = <T,>({ subscribe, get }: Store<T>): T => useSyncExternalStore(subscribe, get, get);
