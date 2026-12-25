import { plainText } from "../../core/text";
import type { TextItem } from "../../core/types";
import { firstSpeech } from "../../core/voice/read-aloud";
import { copyText } from "../../ui/actions";
import { useView } from "../../ui/session";
import { Icon } from "../Icon";
import { readAloud, stopReading } from "./reading";

export function ReplyActions({ item }: { item: TextItem }) {
  const isOff = useView((v) => (v.prefs.speech ?? firstSpeech) === "off");
  const isRead = useView((v) => v.reading?.id === item.id);
  return (
    <>
      <button data-action="copy-message" aria-label="Copy" onClick={() => void copyText(plainText(item), "Copied message")}>
        <Icon name="copy" size={15} />
      </button>
      {!isOff && (
        <button data-action="read-aloud" aria-label={isRead ? "Stop reading" : "Read aloud"} onClick={() => (isRead ? stopReading() : readAloud(item.id))}>
          <Icon name={isRead ? "stop" : "play"} size={15} />
        </button>
      )}
    </>
  );
}
