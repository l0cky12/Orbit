import { asksForPlan, plansOf, UNSURE, whyPicked } from "../../core/providers/defaults";
import { brandOf } from "../../core/providers/catalog";
import type { Overview } from "../../core/providers/types";
import { setPlan } from "../../ui/models";
import { useView } from "../../ui/session";

/** Says why this model answers, and asks for the plan when the provider does not tell it and it matters. */
export function Picked({ provider, overview }: { provider: string; overview: Overview }) {
  const { picksModel, fitsPlan, plans, setUp } = useView(({ prefs }) => prefs);
  if (!picksModel || !fitsPlan) return null;
  const name = overview.cli.find((each) => each.provider === provider)?.name ?? brandOf(provider)?.name ?? "This server";
  if (asksForPlan(provider, overview, plans)) {
    return (
      <div className="onboarding-plan" role="group" aria-label={`Your ${name} plan`}>
        <p>{name} doesn&apos;t say which plan you have. Which one is it?</p>
        <div className="onboarding-brands">
          {plansOf(provider).map((plan) => <button className="pill is-quiet" data-plan={plan.id} key={plan.id} onClick={() => setPlan(provider, plan.id)}>{plan.name}</button>)}
          <button className="pill is-quiet" data-plan={UNSURE} onClick={() => setPlan(provider, UNSURE)}>I&apos;m not sure</button>
        </div>
      </div>
    );
  }
  return <p className="onboarding-why">{whyPicked(provider, name, overview, plans, setUp?.provider === provider ? setUp.model : undefined)} You can change it here at any time.</p>;
}
