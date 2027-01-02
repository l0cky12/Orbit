import { createContext, use, useCallback, useEffect, useMemo, useState } from 'react';
import { connection, useClient } from '../state/app';
import { markSeen, seen } from '../state/keep';
import { useResource } from '../state/use-resource';
import { useStore } from '../state/use-store';
import { rowsOf } from './list';
import { createPreviews, type Preview } from './preview';
import { HomeProfile, type Looks } from './schema';

const REFRESH_MS = 10_000;
const NO_LOOKS: Looks = new Map();
const NO_PREVIEWS: ReadonlyMap<string, Preview> = new Map();

/** The tabs share one list, so the bar can count Bots on every tab and the phone asks for it once. */
export const BotRowsContext = createContext<ReturnType<typeof useBotRows> | null>(null);

export function useSharedBotRows() {
  const rows = use(BotRowsContext);
  if (!rows) throw new Error('This screen must be inside the tabs.');
  return rows;
}

/** Each Bot and room with its look, its state and the last thing said. */
export function useBotRows() {
  const client = useClient();
  const isHome = client.account !== undefined;
  const sessions = useResource(client.sessions, REFRESH_MS);
  const agents = useResource(client.agents, REFRESH_MS);
  const rooms = useResource(client.rooms, REFRESH_MS);
  const loadLooks = useCallback(async (): Promise<Looks> => {
    if (!isHome) return NO_LOOKS;
    const { bots } = await client.request('/v1/home/profile', HomeProfile);
    return new Map(bots.flatMap(({ id, profile }) => (profile ? [[id, profile] as const] : [])));
  }, [client, isHome]);
  const looks = useResource(loadLooks);
  const readPreviews = useMemo(() => createPreviews(client.events), [client]);
  const [previews, setPreviews] = useState(NO_PREVIEWS);
  const { byChat: unsent } = useStore(connection.unsent.store);
  const { byChat: drafts } = useStore(connection.drafts.store);
  const { byChat: seenTo } = useStore(seen);

  // A computer that the phone reaches directly lists its chats, as it did before it had Bots.
  const bots = useMemo(
    () => (isHome ? agents.data : sessions.data?.map(({ id, title }) => ({ id, name: title || 'Untitled chat', sessionId: id }))) ?? [],
    [isHome, agents.data, sessions.data],
  );
  const chats = useMemo(() => {
    const ids = new Set(bots.map(({ sessionId }) => sessionId));
    return sessions.data?.filter(({ id }) => ids.has(id)) ?? [];
  }, [bots, sessions.data]);

  useEffect(() => {
    let isCurrent = true;
    void readPreviews(chats).then((found) => isCurrent && setPreviews(found));
    return () => {
      isCurrent = false;
    };
  }, [readPreviews, chats]);

  // A chat that this phone meets for the first time counts as read, or every Bot would start with a dot.
  useEffect(() => {
    const known = seen.get().byChat;
    markSeen(Object.fromEntries(chats.filter(({ id }) => !(id in known)).map(({ id, lastSeq }) => [id, lastSeq])));
  }, [chats]);

  const rows = useMemo(
    () => rowsOf({ bots, rooms: rooms.data ?? [], sessions: chats, looks: looks.data ?? NO_LOOKS, previews, unsent, drafts, seen: seenTo }),
    [bots, rooms.data, chats, looks.data, previews, unsent, drafts, seenTo],
  );
  const error = sessions.error ?? (isHome ? agents.error : null);
  const reload = useCallback(async () => {
    await Promise.all([sessions.reload(), agents.reload(), rooms.reload(), looks.reload()]);
  }, [sessions.reload, agents.reload, rooms.reload, looks.reload]);
  return {
    rows, chats, error, reload,
    isLoaded: sessions.data !== undefined && (!isHome || agents.data !== undefined),
    others: isHome ? (sessions.data?.length ?? 0) - chats.length : 0,
    canCreateRoom: (agents.data?.length ?? 0) >= 2,
  };
}
