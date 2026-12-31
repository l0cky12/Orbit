const PAUSE = String.raw`[,.:;!?…]+`;
const STOP = /^(?:(?:please|now|can you|could you) )*(?:stop (?:taking notes|listening|transcribing|recording)|leave(?: (?:the|this|our))? (?:call|meeting))(?: (?:the|this|our))?(?: (?:call|meeting))?(?: now)?,?(?: please)?[.!?]*$/i;

/**
 * Anyone in a call can end the recording by saying the Bot's name and "stop recording". It is the only thing that speech can
 * do, because it only takes away: someone who does not want to be recorded cannot reach Skydocked in another way.
 * A name in the middle of a sentence is talk about the Bot.
 */
export function asksToStop(bot: string, text: string): boolean {
  const name = bot.trim().split(/[\s-]+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)).join(String.raw`[\s-]+`);
  const call = new RegExp(String.raw`(?:^|[.!?…]\s+)(?:(?:hey|hi|hello|ok|okay|so|and|um|uh|yeah|yes)[,.]?\s+)*${name}(?![\p{L}\d])\s*(?:${PAUSE}\s*)?((?:please|can you|could you|stop|leave)[^.!?]*[.!?]?)`, 'giu');
  return Array.from(text.matchAll(call)).some(([, asked]) => STOP.test(asked!.trim()));
}
