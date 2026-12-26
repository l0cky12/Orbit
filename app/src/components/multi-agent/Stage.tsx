import type { Bot } from "../../core/types";
import { Chat } from "../chat/Chat";
import { RoomPane } from "./RoomPane";
import { useTeam } from "./state";

/** A room takes the place of the chat until somebody opens a Bot. */
export const Stage = ({ bot }: { bot: Bot }) => (useTeam((team) => team.open) === null ? <Chat bot={bot} /> : <RoomPane bot={bot} />);
