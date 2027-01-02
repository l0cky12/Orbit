import { useStore } from "../lib/store";
import { isNative, shell, troubleOf } from "../native/bridge";
import { choose, type Model } from "../core/providers/catalog";
import { plansToKeep } from "../core/providers/defaults";
import { firstModelOf, lacksProvider, mayHaveSubscription, startingModel, type Automatic, type SetUp } from "../core/providers/readiness";
import { createSampleProviders, sampleOverview, signedOutOverview } from "../core/providers/sample";
import { createProviders } from "../core/providers/store";
import type { Cli, Effort, ModelChoice, Overview, Selection } from "../core/providers/types";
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
function choiceOf(prefs: Prefs, overview: Overview | null): ModelChoice | undefined {
  const first = prefs.picksModel && overview ? startingModel(overview, prefs.disabledModels, automaticOf(prefs)) : undefined;
  return first ? choose(first, first.pickedEffort ?? null) ?? undefined : prefs.model;
}

export const automaticOf = ({ fitsPlan, plans, setUp }: Prefs): Automatic | undefined => (fitsPlan ? { plans, setUp } : undefined);

/** What answers in the chat of a Bot without a model of its own. */
export function useCommonChoice() {
  const prefs = useView((v) => v.prefs);
  return choiceOf(prefs, knownIn(useProviders()));
}

export function useChoice() {
  const prefs = useView((v) => v.prefs);
  const common = useCommonChoice();
  const own = useCurrentBot()?.selection;
  if (own && (prefs.picksModel || !prefs.model)) return { ...own, name: own.model };
  return common;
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
  if (own === undefined && prefs.setUp && prefs.setUp.provider !== configured.configured.provider) return true;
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
  view.set({ prefs: { ...prefs, picksModel: true, fitsPlan: true } });
}

/** Answers come from this provider from now on, with the model that fits the plan until the user picks one. */
export function answerWith(setUp: SetUp) {
  const { model: _before, ...prefs } = view.get().prefs;
  view.set({ prefs: { ...prefs, picksModel: true, fitsPlan: true, setUp } });
}

/** Somebody starts to set up this provider. While another one already answers, that one stays. */
export function aimAt(provider: string) {
  const { prefs } = view.get();
  const { overview } = providers.get();
  if (prefs.picksModel && overview && lacksProvider(overview)) view.set({ prefs: { ...prefs, fitsPlan: true, setUp: { provider } } });
}

const opening = new Set<string>();
/** The sign-in page opens by itself, once, for somebody who just asked for it in this window. */
export const opensSignIn = (provider: Cli) => void opening.add(provider);

function openSignIns({ cli, accounts = [] }: Overview) {
  for (const { provider, login: ownLogin, install } of cli) {
    if (!opening.has(provider)) continue;
    const login = accounts.find((each) => each.provider === provider && each.isNew)?.login ?? ownLogin;
    if (login?.state === "pending" && login.url) {
      opening.delete(provider);
      if (isNative) window.open(login.url, "_blank", "noopener,noreferrer");
    } else if (login?.state === "completed" || [login?.state, install?.run?.state].some((state) => state === "failed" || state === "cancelled" || state === "timed_out")) opening.delete(provider);
  }
}

export function setPlan(provider: string, plan: string) {
  const { prefs } = view.get();
  view.set({ prefs: { ...prefs, plans: { ...prefs.plans, [provider]: plan } } });
}

providers.subscribe(() => {
  const { overview } = providers.get();
  if (overview) openSignIns(overview);
  const { prefs } = view.get();
  if (!overview) return;
  const plans = plansToKeep(overview, prefs.plans);
  // The first provider that answers stays, so that another one can only take over when the user says so. A provider that config.json names needs no such help.
  const first = overview.configured.isStock && prefs.picksModel && prefs.fitsPlan && !prefs.setUp ? startingModel(overview, prefs.disabledModels, automaticOf(prefs)) : undefined;
  if (plans || first) view.set({ prefs: { ...prefs, ...(plans && { plans }), ...(first && { setUp: { provider: first.provider } }) } });
});

function toggleIn(name: "favorites" | "disabledModels", key: string) {
  const { prefs } = view.get();
  const keys = prefs[name] ?? NONE;
  view.set({ prefs: { ...prefs, [name]: keys.includes(key) ? keys.filter((each) => each !== key) : [...keys, key] } });
}

export const toggleFavorite = (key: string) => toggleIn("favorites", key);
export const toggleModel = (key: string) => toggleIn("disabledModels", key);
