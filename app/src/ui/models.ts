import { useStore } from "../lib/store";
import { isNative, shell, troubleOf } from "../native/bridge";
import { choose, type Model } from "../core/providers/catalog";
import { lacksProvider, startingModel } from "../core/providers/readiness";
import { createSampleProviders, sampleOverview, signedOutOverview } from "../core/providers/sample";
import { createProviders } from "../core/providers/store";
import type { Effort, ModelChoice, Overview } from "../core/providers/types";
import { showsSample } from "./params";
import { useView, view } from "./session";
import type { Prefs } from "./state";

export const sampleProviders = createSampleProviders(showsSample ? sampleOverview : signedOutOverview);
export const providers = createProviders(isNative ? shell : sampleProviders, troubleOf);

export const useProviders = () => useStore(providers, (state) => state);

const NONE: readonly string[] = [];
export const useFavorites = () => useView((v) => v.prefs.favorites ?? NONE);

/** The one answer to which model comes next, for the picker, the notice and every message. */
function choiceOf({ picksModel, model }: Prefs, overview: Overview | null): ModelChoice | undefined {
  const first = picksModel && overview ? startingModel(overview) : undefined;
  return first ? choose(first, null) ?? undefined : model;
}

export const useChoice = () => choiceOf(useView((v) => v.prefs), useProviders().overview);
export const currentChoice = () => choiceOf(view.get().prefs, providers.get().overview);

/** Whether Orbit has to look at the providers, perhaps again, before it can pick a model that answers. */
export function needsProviders(): boolean {
  const { overview } = providers.get();
  return view.get().prefs.picksModel === true && (!overview || lacksProvider(overview));
}

export const NO_PROVIDER = "Not sent. Set up a provider in Provider settings first.";
/** Whether the last look at the providers worked and found none that answers. agentd would then try its default, which nobody set up. */
export function hasNoProvider(): boolean {
  const { overview, trouble } = providers.get();
  return overview !== null && trouble === null && needsProviders();
}

export function chooseModel(model: Model, wanted: Effort | null) {
  const { model: _before, picksModel: _until, ...prefs } = view.get().prefs;
  const choice = choose(model, wanted);
  view.set({ prefs: { ...prefs, ...(choice && { model: choice }) } });
}

export function toggleFavorite(key: string) {
  const { prefs } = view.get();
  const favorites = prefs.favorites ?? NONE;
  view.set({ prefs: { ...prefs, favorites: favorites.includes(key) ? favorites.filter((each) => each !== key) : [...favorites, key] } });
}
