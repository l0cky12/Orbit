import { useStore } from "../lib/store";
import { isNative, shell, troubleOf } from "../native/bridge";
import { choose, type Model } from "../core/providers/catalog";
import { createSampleProviders } from "../core/providers/sample";
import { createProviders } from "../core/providers/store";
import type { Effort } from "../core/providers/types";
import { useView, view } from "./session";

export const sampleProviders = createSampleProviders();
export const providers = createProviders(isNative ? shell : sampleProviders, troubleOf);

export const useProviders = () => useStore(providers, (state) => state);

const NONE: readonly string[] = [];
export const useFavorites = () => useView((v) => v.prefs.favorites ?? NONE);
export const useDisabledModels = () => useView((v) => v.prefs.disabledModels ?? NONE);
export const useChoice = () => useView((v) => v.prefs.model);

export function chooseModel(model: Model, wanted: Effort | null) {
  const { model: _before, ...prefs } = view.get().prefs;
  const choice = choose(model, wanted);
  view.set({ prefs: { ...prefs, ...(choice && { model: choice }) } });
}

function toggleIn(name: "favorites" | "disabledModels", key: string) {
  const { prefs } = view.get();
  const keys = prefs[name] ?? NONE;
  view.set({ prefs: { ...prefs, [name]: keys.includes(key) ? keys.filter((each) => each !== key) : [...keys, key] } });
}

export const toggleFavorite = (key: string) => toggleIn("favorites", key);
export const toggleModel = (key: string) => toggleIn("disabledModels", key);
