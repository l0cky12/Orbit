import type { Bot } from "../../core/types";

export const Chat = ({ bot }: { bot: Bot }) => (
  <main className="chat" id="chat">
    {bot.name}
  </main>
);
