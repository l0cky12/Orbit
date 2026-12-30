import { CHIEF_OF_STAFF } from "../core/fresh";
import { createIntroduction, wordsOf } from "../core/introduction";
import { isUnreachable, troubleOf } from "../native/bridge";
import { isReachable } from "../native/desktop";
import { interview, nameBot, takeBack } from "./interview";
import { memoryService } from "./memories";
import { toast } from "./overlay-state";
import { core, onTrouble, saveNow, uiStorage } from "./session";

const chief = () => core.snapshot().bots.find(({ id }) => id === CHIEF_OF_STAFF.id) ?? CHIEF_OF_STAFF;
const iAm = (name = `your ${CHIEF_OF_STAFF.name}`) => `I'm ${name}.`;

export const introduction = createIntroduction({
  storage: uiStorage,
  memory: memoryService,
  /** The Bot already has this name on the screen. When it has another one, the user renamed it since then. */
  async nameBot(name) {
    if (chief().name !== name) return;
    try {
      await nameBot(name);
    } catch (error) {
      if (!isUnreachable(error)) {
        await takeBack(name, CHIEF_OF_STAFF.name);
        interview.correct(iAm(name), iAm());
      }
      throw error;
    }
  },
  isWaiting: isUnreachable,
  onRefused: (error) => toast(`Skydocked couldn't save a name from setup. ${troubleOf(error)}`),
  onTrouble,
});

/**
 * Acts on the answers when setup closes, or at the next launch when that was cut off. Returns false when there are none, so the chat can still ask.
 * The Bot's new name and look reach the disk before the answers count as given. Until then each launch tries again, and what the user changed since stays.
 */
export function introduce() {
  const { name, botName, shape, color, topics, passed, given } = introduction.get();
  if (given) return true;
  const you = wordsOf(name);
  const bot = wordsOf(botName);
  if (!passed && !you && !bot && !shape && !color && !topics?.length) return false;
  const now = chief();
  core.updateBot({
    botId: CHIEF_OF_STAFF.id,
    patch: {
      ...(bot && now.name === CHIEF_OF_STAFF.name && { name: bot }),
      ...(shape && now.shape === CHIEF_OF_STAFF.shape && { shape }),
      ...(color && now.color === CHIEF_OF_STAFF.color && { color }),
    },
  });
  interview.welcome(`${you ? `Nice to meet you, ${you}.` : "Hi."} ${iAm(bot || undefined)} What can I help you with?`);
  void saveNow().then((isSaved) => {
    if (!isSaved) return;
    introduction.write({ given: true });
    if (isReachable()) void introduction.settle();
  });
  return true;
}
