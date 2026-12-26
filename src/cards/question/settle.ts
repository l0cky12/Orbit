import type { Engine } from '../../engine.js';
import type { EventLog } from '../../events.js';
import { cardsIn, checkedSettlement, messageOf, type QuestionCard, type Settlement } from './card.js';

type SettleResult = { result: 'settled' | 'already_settled'; card: QuestionCard } | 'unknown_card' | 'busy';

/** Records the answer and starts the Bot's next turn in one transaction, so a card is settled once however often it is sent. */
export function settleCard({ engine, log }: { engine: Engine; log: EventLog }, sessionId: string, callId: string, given: Settlement): SettleResult {
  return log.transaction((): SettleResult => {
    const events = log.read(sessionId);
    const card = cardsIn(events).find((candidate) => candidate.callId === callId);
    if (!card) return 'unknown_card';
    if (card.state !== 'pending') return { result: 'already_settled', card };
    const settlement = checkedSettlement(card.questions, given);
    const asked = events.find((event) => event.kind === 'turn_started' && event.turnId === card.turnId);
    const selection = asked?.kind === 'turn_started' ? asked.selection : undefined;
    const posted = engine.post(sessionId, messageOf(card.questions, settlement), undefined, selection, undefined, { ...settlement, callId });
    if (posted !== 'started') return 'busy';
    return { result: 'settled', card: { ...card, ...settlement } };
  });
}
