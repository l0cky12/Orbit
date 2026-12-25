import { useStore } from "../lib/store";
import { isNative, shell, troubleOf } from "../native/bridge";
import { choose, type Model } from "../core/providers/catalog";
import { createSampleProviders, sampleOverview, signedOutOverview } from "../core/providers/sample";
import { createProviders } from "../core/providers/store";
import type { Effort } from "../core/providers/types";
import { showsSample } from "./params";
import { useView, view } from "./session";

export const sampleProviders = createSampleProviders(showsSample ? sampleOverview : signedOutOverview);
export const providers = createProviders(isNative ? shell : sampleProviders, troubleOf);

export const useProviders = () => useStore(providers, (state) => state);

const NONE: readonly string[] = [];
export const useFavorites = () => useView((v) => v.prefs.favorites ?? NONE);
export const useChoice = () => useView((v) => v.prefs.model);

export function chooseModel(model: Model, wanted: Effort | null) {
  const { model: _before, ...prefs } = view.get().prefs;
  const choice = choose(model, wanted);
  view.set({ prefs: { ...prefs, modelSettled: true, ...(choice && { model: choice }) } });
}

export function toggleFavorite(key: string) {
  const { prefs } = view.get();
  const favorites = prefs.favorites ?? NONE;
  view.set({ prefs: { ...prefs, favorites: favorites.includes(key) ? favorites.filter((each) => each !== key) : [...favorites, key] } });
}
