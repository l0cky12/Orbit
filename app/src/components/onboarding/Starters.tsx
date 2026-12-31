import { OFFLINE_NOTE } from "../../core/activity";
import { CHIEF_OF_STAFF } from "../../core/fresh";
import type { Bot } from "../../core/types";
import { useStore } from "../../lib/store";
import { focusComposer, writeMessage } from "../../ui/actions";
import { interview } from "../../ui/interview";
import { introduction } from "../../ui/introduction";
import { useProviders } from "../../ui/models";
import { useItems, useView, useWorld } from "../../ui/session";
import { startersFor } from "./topics";

function start(botId: string, text: string) {
  interview.skipAll();
  writeMessage(botId, text);
  focusComposer();
}

/** Ideas for the first message. Choosing one only writes it in the composer, so nothing is sent before the user sends it. */
export function Starters({ bot, noProvider }: { bot: Bot; noProvider: boolean }) {
  const isEmpty = !useItems(bot.id).some(({ id }) => id !== OFFLINE_NOTE);
  const isReady = useWorld((world) => world.conversations[bot.id]?.phase === "ready");
  const hasDraft = useView((v) => Boolean(v.drafts[bot.id]?.trim()));
  const topics = useStore(introduction, (answers) => answers.topics);
  const isKnown = useProviders().overview !== null;
  if (bot.id !== CHIEF_OF_STAFF.id || !isReady || !isEmpty || hasDraft || !isKnown || noProvider) return null;
  return (
    <div className="starters" role="group" aria-label="Ideas for a first message">
      {startersFor(topics).map(({ label, text }) => (
        <button className="pill is-quiet" data-action="starter" key={label} onClick={() => start(bot.id, text)}>{label}</button>
      ))}
    </div>
  );
}
