import { plainText } from "../../core/text";
import type { TextItem } from "../../core/types";
import { copyText } from "../../ui/actions";
import { useView } from "../../ui/session";
import { canReadAloud, readAloud, stopReading } from "./reading";

export function ReplyActions({ item }: { item: TextItem }) {
  const canRead = useView(canReadAloud);
  const isRead = useView((v) => v.reading?.id === item.id);
  return (
    <>
      <button data-action="copy-message" aria-label="Copy" onClick={() => void copyText(plainText(item), "Copied message")} />
      {canRead && (
        <button
          data-action="read-aloud"
          data-reading={isRead || undefined}
          aria-label={isRead ? "Stop reading" : "Read aloud"}
          onClick={() => (isRead ? stopReading() : readAloud(item.id))}
        />
      )}
    </>
  );
}
