import { useStore } from "../lib/store";
import { isNative, shell, troubleOf } from "../native/bridge";
import { choose, type Model } from "../core/providers/catalog";
import { firstModelOf, lacksProvider, mayHaveSubscription, startingModel } from "../core/providers/readiness";
import { createSampleProviders, sampleOverview, signedOutOverview } from "../core/providers/sample";
import { createProviders } from "../core/providers/store";
import type { Effort, ModelChoice, Overview, Selection } from "../core/providers/types";
import { showsSample } from "./params";
import { useCurrentBot, useView, view } from "./session";
import type { Prefs } from "./state";

export const sampleProviders = createSampleProviders(showsSample ? sampleOverview : signedOutOverview);
export const providers = createProviders(isNative ? shell : sampleProviders, troubleOf);

export const useProviders = () => useStore(providers, (state) => state);

const NONE: readonly string[] = [];
export const useFavorites = () => useView((v) => v.prefs.favorites ?? NONE);
export const useDisabledModels = () => useView((v) => v.prefs.disabledModels ?? NONE);

const knownIn = ({ overview, configured }: ReturnType<typeof providers.get>) => overview ?? configured;

/** The one answer to which model comes next, for the picker, the notice and every message. */
function choiceOf({ picksModel, model, disabledModels }: Prefs, overview: Overview | null): ModelChoice | undefined {
  const first = picksModel && overview ? startingModel(overview, disabledModels) : undefined;
  return first ? choose(first, null) ?? undefined : model;
}

export function useChoice() {
  const prefs = useView((v) => v.prefs);
  const known = knownIn(useProviders());
  const own = useCurrentBot()?.selection;
  if (own && (prefs.picksModel || !prefs.model)) return { ...own, name: own.model };
  return choiceOf(prefs, known);
}
/** A Bot's own model comes before the one that Skydocked picks, but not before the one that the user picked. */
export const currentChoice = (own?: Selection) =>
  own && view.get().prefs.picksModel ? undefined : choiceOf(view.get().prefs, knownIn(providers.get()));

/** Whether Skydocked has to look at the providers, perhaps again, before it can pick a model that answers. */
export function needsProviders(own?: Selection): boolean {
  const { prefs } = view.get();
  const { overview, configured } = providers.get();
  if (!prefs.picksModel) return false;
  if (overview) return lacksProvider(overview, own);
  if (!configured || lacksProvider(configured, own)) return true;
  if (own === undefined && mayHaveSubscription(configured)) return true;
  // When the user turned off every model of this provider, another one has the model to pick.
  return own === undefined && !firstModelOf(configured.configured, configured, prefs.disabledModels);
}

/** Ends as soon as there is a model that answers, or else once agentd has looked at every provider. */
export async function findModel(own?: Selection): Promise<void> {
  const everything = providers.load();
  await Promise.race([everything, providers.loadConfigured().then(() => (needsProviders(own) ? everything : undefined))]);
}

export const NO_PROVIDER = "Not sent. Set up a provider in Provider settings first.";
/** Whether the last look at the providers worked and found none that answers. agentd would then try its default, which nobody set up. */
export function hasNoProvider(own?: Selection): boolean {
  const { overview, trouble } = providers.get();
  return overview !== null && trouble === null && needsProviders(own);
}

// A user pick always has an explicit account choice, even when it follows the provider default.
export function chooseModel(model: Model, wanted: Effort | null, account = "") {
  const { model: _before, picksModel: _until, ...prefs } = view.get().prefs;
  const choice = choose(model, wanted, account);
  view.set({ prefs: { ...prefs, ...(choice && { model: choice }) } });
}

export function clearModel() {
  const { model: _before, ...prefs } = view.get().prefs;
  view.set({ prefs: { ...prefs, picksModel: true } });
}

function toggleIn(name: "favorites" | "disabledModels", key: string) {
  const { prefs } = view.get();
  const keys = prefs[name] ?? NONE;
  view.set({ prefs: { ...prefs, [name]: keys.includes(key) ? keys.filter((each) => each !== key) : [...keys, key] } });
}

export const toggleFavorite = (key: string) => toggleIn("favorites", key);
export const toggleModel = (key: string) => toggleIn("disabledModels", key);
