import { createStore } from '../state/store';
import { useStore } from '../state/use-store';

type Viewer = { id: string | null; isFull: boolean };

const viewer = createStore<Viewer>({ id: null, isFull: false });

export const openPage = (id: string) => viewer.set({ id, isFull: false });
export const closePage = () => viewer.set({ id: null, isFull: false });
export const setFull = (isFull: boolean) => viewer.set({ isFull });
export const useViewer = () => useStore(viewer);
