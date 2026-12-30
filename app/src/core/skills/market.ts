import { createStore } from "../../lib/store";
import type { Market, MarketService, PackChange } from "./packs";

interface State {
  readonly market: Market;
  readonly loading: boolean;
  readonly trouble: string | null;
}

const localCopies = ({ downloads, builtIn = [] }: Market): Market => ({ downloads, builtIn, catalogs: [], problems: [] });

export function createMarket(service: MarketService, troubleOf: (error: unknown) => string, onChange: () => Promise<void>) {
  const store = createStore<State>({ market: { catalogs: [], downloads: [], problems: [] }, loading: false, trouble: null });
  let latest = 0;

  async function refresh(localFirst = false) {
    const request = ++latest;
    // The daemon may still have the previous GitHub account's catalog in memory.
    store.set({ loading: true, trouble: null, ...(localFirst && { market: localCopies(store.get().market) }) });
    try {
      if (localFirst) {
        const market = await service.listSkillPacks();
        if (request !== latest) return;
        store.set({ market: localCopies(market) });
      }
      const market = await service.refreshSkillPacks();
      if (request === latest) store.set({ market, loading: false });
    } catch (error) {
      if (request === latest) store.set({ loading: false, trouble: troubleOf(error), market: localCopies(store.get().market) });
    }
  }

  async function change(decision: PackChange) {
    const market = await service.changeSkillPack(decision);
    latest++;
    store.set({ market, loading: false, trouble: null });
    await onChange();
  }

  return { ...store, refresh, change, preview: service.previewSkill };
}
