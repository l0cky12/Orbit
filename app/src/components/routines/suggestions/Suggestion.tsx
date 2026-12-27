import { useEffect, useSyncExternalStore } from "react";
import { troubleOf } from "../../../native/bridge";
import type { RoutineOffer } from "../../../native/routine-offer";
import type { ShownOffer } from "../../../native/routine-suggestions";
import { whenText } from "../../../native/schedule";
import { closeDialog, openDialog, toast } from "../../../ui/overlay-state";
import { routineSuggestions } from "../../../ui/session";
import { Icon } from "../../Icon";
import { RoutineForm } from "../RoutineForm";
import "./suggestion.css";

const none = () => null;
const subscribe = routineSuggestions?.store.subscribe ?? (() => () => {});
const readOffer = () => routineSuggestions?.store.get().offer ?? null;
const readWorking = () => routineSuggestions?.store.get().working ?? false;

const SOURCE = { tasks: "Google Tasks", calendar: "Google Calendar" };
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
  const dismiss = () => routineSuggestions?.dismiss(shown).catch((error: unknown) => toast(troubleOf(error)));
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
          {offer.kind === "repeat" && <p>{REASON[offer.service].repeat}</p>}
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
  if (!suggestions || current !== shown) {
    return (
      <div className="routine-suggestion-stale">
        <p role="status">This routine suggestion is no longer available.</p>
        <button className="pill is-quiet" type="button" onClick={closeDialog}>Close</button>
      </div>
    );
  }
  return (
    <RoutineForm
      botId={shown.botId}
      routine={undefined}
      onSaved={() => toast("Routine created.")}
      review={{ offer: shown.offer, details: <ReviewDetails offer={shown.offer} />, create: (draft) => suggestions.create(shown, draft) }}
    />
  );
}

function ReviewDetails({ offer }: { offer: RoutineOffer }) {
  return (
    <div className="routine-suggestion-details">
      <p>{REASON[offer.service][offer.kind]}</p>
      <dl>
        <div><dt>Source</dt><dd>{SOURCE[offer.service]} · {offer.account}</dd></div>
        <div><dt>Scheduled model</dt><dd>{offer.provider} · {offer.model}</dd></div>
        <div><dt>Permitted tool</dt><dd><code>{offer.tool}</code></dd></div>
        <div><dt>Approval</dt><dd>{offer.approval === "ask" ? "Ask before using this tool" : "Allow this tool without asking"}</dd></div>
      </dl>
      <p className="fine">Scheduled runs count toward your usual model usage. Your provider's normal charges apply.</p>
    </div>
  );
}
