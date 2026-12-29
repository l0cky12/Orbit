import { useEffect, useSyncExternalStore } from "react";
import { troubleOf } from "../../../native/bridge";
import type { ShownOffer } from "../../../native/routine-suggestions";
import { whenText } from "../../../native/schedule";
import { focusComposer } from "../../../ui/actions";
import { openDialog, toast } from "../../../ui/overlay-state";
import { routineSuggestions } from "../../../ui/session";
import { Icon } from "../../Icon";
import { RoutineForm } from "../RoutineForm";
import { ReadDetails } from "./ReadAccess";
import "./suggestion.css";

const none = () => null;
const subscribe = routineSuggestions?.store.subscribe ?? (() => () => {});
const readOffer = () => routineSuggestions?.store.get().offer ?? null;
const readWorking = () => routineSuggestions?.store.get().working ?? false;

const SUMMARY = { tasks: "Open task summary", calendar: "Calendar summary" };
const REASON = {
  tasks: {
    starter: "You just checked your open tasks.",
    repeat: "You checked your open tasks around this time on three days.",
  },
  calendar: {
    starter: "You just checked today's calendar.",
    repeat: "You checked your calendar around this time on three days.",
  },
};

export function useChatRoutineOffer(botId: string) {
  const shown = useSyncExternalStore(subscribe, readOffer, none);
  const offer = shown?.botId === botId ? shown : null;
  useEffect(() => {
    if (!offer) return;
    const delay = Math.max(0, Date.parse(offer.offer.expiresAt) - Date.now());
    const timer = window.setTimeout(() => routineSuggestions?.expire(offer), delay);
    return () => window.clearTimeout(timer);
  }, [offer]);
  return offer;
}

export function RoutineSuggestion({ shown }: { shown: ShownOffer }) {
  const { offer } = shown;
  const working = useSyncExternalStore(subscribe, readWorking, () => false);
  const dismiss = () => routineSuggestions?.dismiss(shown).then(focusComposer).catch((error: unknown) => toast(troubleOf(error)));
  const review = () => {
    if (!routineSuggestions?.isCurrent(shown)) return toast("This routine suggestion is no longer available.");
    openDialog({
      className: "dialog-small dialog-routine dialog-routine-suggestion",
      title: "Review routine",
      body: <Review shown={shown} />,
    });
  };
  return (
    <div className="routine-suggestion" data-routine-suggestion={offer.kind} role="group" aria-label="Routine suggestion">
      <Icon name="clock" size={17} />
      <div className="routine-suggestion-copy">
        <div role="status">
          <p className="routine-suggestion-plan">{SUMMARY[offer.service]} · {whenText(offer.schedule)}</p>
          {offer.kind === "repeat" && <p>{REASON[offer.service].repeat} Want to repeat this check?</p>}
        </div>
        <div className="routine-suggestion-actions">
          <button className="pill is-quiet" onClick={review} disabled={working}>Review routine</button>
          <button className="pill is-quiet" onClick={() => void dismiss()} disabled={working}>Dismiss</button>
        </div>
      </div>
    </div>
  );
}

function Review({ shown }: { shown: ShownOffer }) {
  const current = useSyncExternalStore(subscribe, readOffer, none);
  const suggestions = routineSuggestions;
  if (!suggestions) return null;
  return (
    <RoutineForm
      botId={shown.botId}
      routine={undefined}
      onSaved={() => {
        toast("Routine created.");
        // The form closes next, and the button that opened it goes away with the suggestion.
        queueMicrotask(focusComposer);
      }}
      review={{
        current: current === shown,
        offer: shown.offer,
        details: <>
          <p>{REASON[shown.offer.service][shown.offer.kind]}</p>
          {shown.offer.kind === "repeat" && <p>Pick your workdays under Chosen days or use Interval for a rotating schedule.</p>}
          <ReadDetails read={shown.offer} />
        </>,
        create: (draft) => suggestions.create(shown, draft),
      }}
    />
  );
}
