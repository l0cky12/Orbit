import { createContext } from 'react';

/** Each chat provides its own opener, even when another chat is pushed over it. */
export const OpenPage = createContext<(id: string) => void>(() => {});
