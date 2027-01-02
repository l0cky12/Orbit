import { useState } from "react";
import { previewImport } from "../../core/import";
import { shell } from "../../native/bridge";
import { decryptChat, encryptChat, type HistorySlot } from "../../native/home-history";
import type { Enrollment } from "../../native/preference-sync";
import { addCopies, currentCopies } from "../../ui/imports";
import { core, preferences, useCurrentBot } from "../../ui/session";
import { ask, Field, textIn } from "./form";
import { Row, Section } from "./setting-rows";

export function HistoryTransfer({ account }: { account: Enrollment }) {
  const [slot, setSlot] = useState<HistorySlot>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const bot = useCurrentBot();
  const { session, key } = account;
  const active = () => preferences.status.get().account?.session === session;

  async function run(action: () => Promise<string>) {
    if (busy || !active()) return;
    setBusy(true);
    setMessage("");
    try {
      setMessage(await action());
    } catch (error) {
      setSlot(undefined);
      setMessage(error === "conflict" ? "The copy changed. Check Home again."
        : error === "unsupported" ? "This Home does not support encrypted copies."
        : "Could not complete the transfer. Check Home and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function transfer(current: HistorySlot, form: FormData) {
    const pass = textIn(form, "passphrase");
    if (current.ciphertext) {
      const copy = await decryptChat(current.ciphertext, key, pass).catch(() => null);
      if (!copy) return "Cannot open this copy. Check the passphrase and account.";
      if (!active()) return "Disconnected.";
      const state = previewImport([copy], core.snapshot(), currentCopies())[0]?.state;
      if (state === "unloaded") return "Open the matching local chat first so Skydocked can check for duplicates.";
      const result = await addCopies([copy]);
      if (typeof result === "string") return "Could not save the copy. Check local storage and try again.";
      return result.added ? "Saved to Imported copies on this device." : "This chat is already here or empty.";
    }
    if (!bot) return "Open a chat first.";
    if (pass.trim().length < 16 || pass !== textIn(form, "repeat")) return "Enter the same passphrase of at least 16 characters twice.";
    const world = core.snapshot();
    const chat = world.conversations[bot.id];
    if (chat?.phase !== "ready" || !chat.items.length) return "Open a chat with messages first.";
    const ciphertext = await encryptChat(world, bot.id, key, pass).catch(() => null);
    if (!ciphertext) return "Cannot encrypt this chat. Load the full history and check that it fits in 2 MiB.";
    if (!active()) return "Disconnected.";
    setSlot(await shell.history(session, { revision: current.revision, ciphertext }));
    return "Encrypted copy sent. Enter the same passphrase on your other device.";
  }

  return (
    <Section title="Transfer chat history">
      <Row label="One encrypted copy" note="Send a read-only copy of the open chat. The original stays here. No commands or approvals run on the other device.">
        <button className="pill" disabled={busy} onClick={() => void run(async () => {
          setSlot(await shell.history(session));
          return "";
        })}>Check for a copy</button>
      </Row>
      {slot && (
        <form key={slot.revision} onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          event.currentTarget.reset();
          void run(() => transfer(slot, form));
        }}>
          <p>{slot.ciphertext ? "A copy is available. Importing saves it as ordinary chat history on this device."
            : `Send the current chat with ${bot?.name ?? "your Bot"} to ${account.email}. Check it for sensitive information first. Choose a unique passphrase and keep it safe. Home cannot recover it.`}</p>
          <Field label="Copy passphrase" name="passphrase" required minLength={16} type="password" autoComplete="new-password" />
          {!slot.ciphertext && <Field label="Repeat passphrase" name="repeat" required type="password" autoComplete="new-password" />}
          <button className="pill is-solid" disabled={busy} type="submit">{slot.ciphertext ? "Import copy" : "Encrypt and send"}</button>
          {slot.ciphertext && <button type="button" className="pill" disabled={busy} onClick={() => ask({
            title: "Remove the copy from Home?",
            text: "Other devices will no longer be able to download it. Local copies stay where they are.",
            confirm: "Remove copy", danger: true,
            onSubmit: () => void run(async () => {
              setSlot(await shell.history(session, { revision: slot.revision, ciphertext: null }));
              return "Removed the copy from Home.";
            }),
          })}>Remove from Home</button>}
        </form>
      )}
      <p role="status">{busy ? "Working…" : message}</p>
    </Section>
  );
}
