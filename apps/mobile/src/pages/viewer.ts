import { createStore } from '../state/store';
import { useStore } from '../state/use-store';

/** `version` is null while the viewer follows the newest one. */
type Viewer = { id: string | null; version: number | null; isFull: boolean };

const CLOSED: Viewer = { id: null, version: null, isFull: false };
const viewer = createStore<Viewer>(CLOSED);

export const openPage = (id: string) => viewer.set({ ...CLOSED, id });
export const closePage = () => viewer.set(CLOSED);
export const showVersion = (version: number | null) => viewer.set({ version });
export const setFull = (isFull: boolean) => viewer.set({ isFull });
export const useViewer = () => useStore(viewer);
