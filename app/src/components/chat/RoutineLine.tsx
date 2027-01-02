import type { EventItem } from "../../core/types";
import { Icon } from "../Icon";
import { openRoutines } from "../routines/Routines";

interface RoutineLineProps {
  item: EventItem;
  routine: NonNullable<EventItem["routine"]>;
  botId: string;
  className: string;
  "data-gap": string;
  "data-key": string;
}

/** What a routine did, above its answer in the chat. It opens the run, or the routine when there is none. */
export const RoutineLine = ({ item, routine, botId, ...frame }: RoutineLineProps) => (
  <div {...frame}>
    {item.lead}
    <button className="msg-routine" data-action="open-routine" onClick={() => openRoutines(botId, routine.id, routine.runId)}>
      <Icon name={item.icon} size={13} />
      <span>{item.detail}</span>
    </button>
  </div>
);
