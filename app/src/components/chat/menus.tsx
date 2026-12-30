import type { Item } from "../../core/types";
import { plainText } from "../../core/text";
import { canSendAgain, copyText, focusComposer, sendAgain } from "../../ui/actions";
import { useChoice } from "../../ui/models";
import { build } from "../../ui/build";
import { openComputerUse } from "../../ui/computer-use";
import { closeMenus, openMenu, toast, type Anchor } from "../../ui/overlay-state";
import { core, currentBot, itemsOf, native, patchReply, routineSuggestions, useItems, view } from "../../ui/session";
import { Icon } from "../Icon";
import { enabled as remindersEnabled } from "../reminders/client";
import { openReminder } from "../reminders/Editor";
import { openSkillPicker } from "../skills/SkillPicker";
import { pickFiles } from "./attachments";
import { canReadAloud, readAloud } from "./reading";
import { canReply, markdownOf, resendOf } from "./resend";

const REACTIONS = ["👍", "👎", "❤️", "😂", "🎉"];
const EMOJI = "😀 😄 😁 😂 🤣 🙂 😉 😍 🥰 😘 😎 🤓 🤔 🫡 😴 🥳 😮 😢 😭 😤 🙃 🫠 🤯 🥶 👍 👎 👏 🙌 🙏 💪 👀 🫶 ❤️ 🧡 💛 💚 💙 💜 🔥 ✨ 🎉 🎊 🚀 ⭐ ✅ ❌ 💡 📌 🌊 🌱 ☕ 🍋".split(" ");

const reactionIn = (items: readonly Item[], itemId: string) => {
  const item = items.find(({ id }) => id === itemId);
  return item?.kind === "text" ? item.reaction : undefined;
};

export function toggleReaction(botId: string, itemId: string, emoji: string) {
  core.react({ botId, itemId, emoji: reactionIn(itemsOf(botId), itemId) === emoji ? null : emoji });
}

export function replyTo(itemId: string) {
  const bot = currentBot();
  if (bot) view.set(patchReply(bot.id, itemId));
  focusComposer();
}

interface ReactionsProps {
  anchor: Anchor;
  botId: string;
  itemId: string;
}

function Reactions({ anchor, botId, itemId }: ReactionsProps) {
  const chosen = reactionIn(useItems(botId), itemId);
  return (
    <div className="menu-reactions">
      {REACTIONS.map((emoji) => (
        <button
          role="menuitem"
          data-emoji={emoji}
          aria-pressed={chosen === emoji}
          aria-label={`React ${emoji}`}
          key={emoji}
          onClick={() => {
            closeMenus();
            toggleReaction(botId, itemId, emoji);
          }}
        >
          {emoji}
        </button>
      ))}
      <button
        role="menuitem"
        data-emoji="more"
        aria-label="More reactions"
        onClick={({ currentTarget }) => {
          const { left, top } = (currentTarget.closest(".menu") ?? currentTarget).getBoundingClientRect();
          closeMenus();
          openEmojiPicker(anchor instanceof Element ? anchor : { x: left, y: top }, botId, itemId);
        }}
      >
        <Icon name="smilePlus" size={16} />
      </button>
    </div>
  );
}

function openEmojiPicker(anchor: Anchor, botId: string, itemId: string) {
  const pick = (emoji: string) => {
    closeMenus();
    toggleReaction(botId, itemId, emoji);
  };
  const body = (
    <div className="emoji-picker">
      <h4>Pick a reaction</h4>
      <div className="emoji-grid">
        {EMOJI.map((emoji) => (
          <button data-emoji={emoji} key={emoji} onClick={() => pick(emoji)}>
            {emoji}
          </button>
        ))}
      </div>
    </div>
  );
  openMenu(anchor, [{ body }], { width: 306 });
}

export const openReactMenu = (anchor: HTMLElement, botId: string, itemId: string) =>
  openMenu(anchor, [{ body: <Reactions anchor={anchor} botId={botId} itemId={itemId} /> }], { width: 212 });

/** Looks the message up again, because a newer reply can arrive while the menu is open. */
function repeat(botId: string, itemId: string) {
  const again = resendOf(itemsOf(botId), itemId);
  if (again) sendAgain(botId, again.text);
}

export function countReadText(locale: string) {
  switch (locale.split("-")[0]) {
    case "es": return { label: "Contar para rutinas", ok: "Consulta incluida en las sugerencias de rutinas.", failed: "No se pudo incluir esta consulta." };
    case "fr": return { label: "Compter pour les routines", ok: "Consultation incluse dans les suggestions de routines.", failed: "Impossible d’inclure cette consultation." };
    case "de": return { label: "Für Routinen mitzählen", ok: "Diese Abfrage zählt für Routinenvorschläge.", failed: "Diese Abfrage konnte nicht gezählt werden." };
    default: return { label: "Count for routines", ok: "This check counts toward routine suggestions.", failed: "Couldn’t count this check." };
  }
}

export function openMessageMenu(anchor: Anchor, botId: string, item: Item) {
  const message = item.kind === "text" && /^t\d+$/.test(item.id) ? Number(item.id.slice(1)) : 0;
  const markdown = markdownOf(item);
  const again = resendOf(itemsOf(botId), item.id);
  const stop = native?.stopForMessage(botId, item.id);
  const count = routineSuggestions?.countAction(botId, item.id);
  const words = countReadText(navigator.language);
  openMenu(anchor, [
    { body: <Reactions anchor={anchor} botId={botId} itemId={item.id} /> },
    "-",
    ...(canReply(item, !!native) ? [{ label: "Reply", icon: "reply" as const, run: () => replyTo(item.id) }] : []),
    ...(remindersEnabled && message && core.snapshot().bots.some((bot) => bot.id === botId && !bot.shared)
      ? [{ label: "Remind me", icon: "clock" as const, run: () => openReminder({ botId, source: { message }, label: plainText(item) }) }] : []),
    ...(count ? [{ label: words.label, icon: "again" as const, run: () => void count().then((ok) => toast(ok ? words.ok : words.failed)) }] : []),
    ...(stop ? [{ label: "Stop request", icon: "stop" as const, run: stop }] : []),
    { label: "Copy", icon: "copy", run: () => void copyText(plainText(item), "Copied message") },
    { label: "Copy as Markdown", icon: "page", disabled: markdown === null, run: () => void copyText(markdown ?? "", "Copied as Markdown") },
    ...(again ? [{ label: again.label, icon: "again" as const, disabled: !canSendAgain(botId), run: () => repeat(botId, item.id) }] : []),
    { label: "Copy request ID", icon: "hash", run: () => void copyText(build.requestId(item.id), "Copied request ID") },
    ...(canReadAloud() ? [{ label: "Read aloud", icon: "speaker" as const, disabled: item.kind !== "text", run: () => readAloud(item.id) }] : []),
  ], { width: count ? 252 : 212 });
}

function ComputerUseNote() {
  const choice = useChoice();
  return (
    <div className="computer-use-note">
      Can switch apps, click and type without asking again. {choice ? `${choice.provider} / ${choice.model}` : "Your model"} receives screenshots of all monitors and open app titles.
    </div>
  );
}

export function openComposerMenu(anchor: HTMLElement, botId: string) {
  const { notes, openQuickChat } = build;
  openMenu(anchor, [
    { label: "Attach files", value: "100 MB", icon: "paperclip", run: () => pickFiles("files") },
    { label: "Select Office text", icon: "page", run: () => pickFiles("excerpts") },
    openQuickChat
      ? { label: "Quick Chat", icon: "pointer", run: () => openQuickChat(botId) }
      : { label: "Point and Chat", icon: "pointer", run: () => toast("Point and Chat arrives with the desktop build") },
    { label: "Start Computer Use", value: "Full desktop", icon: "pointer", run: () => void openComputerUse("desktop", botId) },
    { body: <ComputerUseNote /> },
    { label: "Use a skill", icon: "page", run: () => openSkillPicker(anchor, botId) },
    { label: "Teach a task", icon: "record", run: () => toast(notes.teach) },
  ], { side: "above", frame: anchor.closest(".composer"), width: 284, className: "composer-menu" });
}
