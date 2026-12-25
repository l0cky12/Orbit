import { plainText } from "../../core/text";
import type { TextItem } from "../../core/types";
import { copyText } from "../../ui/actions";
import { useView } from "../../ui/session";
import { Icon } from "../Icon";
import { canReadAloud, readAloud, stopReading } from "./reading";

export function ReplyActions({ item }: { item: TextItem }) {
  const canRead = useView(canReadAloud);
  const isRead = useView((v) => v.reading?.id === item.id);
  return (
    <>
      <button data-action="copy-message" aria-label="Copy" onClick={() => void copyText(plainText(item), "Copied message")}>
        <Icon name="copy" size={15} />
      </button>
      {canRead && (
        <button data-action="read-aloud" aria-label={isRead ? "Stop reading" : "Read aloud"} onClick={() => (isRead ? stopReading() : readAloud(item.id))}>
          <Icon name={isRead ? "stop" : "play"} size={15} />
        </button>
      )}
    </>
  );
}
