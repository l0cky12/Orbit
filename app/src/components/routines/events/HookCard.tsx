import { useState } from "react";
import type { Hook } from "../../../core/triggers/types";
import { troubleOf } from "../../../native/bridge";
import { copyText } from "../../../ui/actions";
import { toast } from "../../../ui/overlay-state";
import { ask } from "../../dialogs/form";
import { Row } from "../../dialogs/setting-rows";
import { triggers } from "./client";

function secretNote(hasSecret: Hook["hasSecret"]): string {
  if (hasSecret === null) return "The keychain did not open, so Skydocked refuses every request until it does.";
  return hasSecret ? "A secret is set. Skydocked can't show it again." : "No secret yet, so Skydocked refuses every request.";
}

interface HookCardProps {
  routineId: string;
  hook: Hook;
  /** Asks for the log again, so that the card shows the secret that was just made. */
  onChanged: () => void;
}

export function HookCard({ routineId, hook, onChanged }: HookCardProps) {
  const [secret, setSecret] = useState<string>();
  const [working, setWorking] = useState(false);
  const mayExist = hook.hasSecret !== false;
  const make = () => {
    setWorking(true);
    triggers.rotateSecret(routineId).then(
      (made) => {
        setSecret(made);
        onChanged();
      },
      (error: unknown) => toast(troubleOf(error)),
    ).finally(() => setWorking(false));
  };
  const rotate = () =>
    ask({
      title: "Rotate the secret?",
      text: "The old secret stops working at once, so whatever sends events must use the new one. Skydocked shows the new secret only once.",
      confirm: "Rotate secret",
      danger: true,
      onSubmit: make,
    });
  return (
    <section className="event-hook" data-hook-secret={mayExist ? "set" : "none"}>
      <h3>Webhook</h3>
      <div className="setting-card">
        <Row label="Address" source={hook.url}>
          <button className="pill is-quiet" data-action="copy-hook-address" aria-label="Copy the address" onClick={() => void copyText(hook.url, "Copied the address")}>
            Copy
          </button>
        </Row>
        <Row label="Secret" note={secretNote(hook.hasSecret)}>
          <button
            className="pill is-quiet" data-action={mayExist ? "rotate-hook-secret" : "create-hook-secret"}
            disabled={working} onClick={mayExist ? rotate : make}
          >
            {mayExist ? "Rotate secret" : "Create secret"}
          </button>
        </Row>
        {secret && (
          <div className="event-secret" role="status">
            <code data-hook-secret-value>{secret}</code>
            <button className="pill is-quiet" data-action="copy-hook-secret" aria-label="Copy the secret" onClick={() => void copyText(secret, "Copied the secret")}>
              Copy
            </button>
            <p className="fine">Skydocked does not show this secret again. Copy it now.</p>
          </div>
        )}
      </div>
      {!hook.isPublic && (
        <p className="fine event-private">This address only works on this computer until publicUrl is set in config.json.</p>
      )}
    </section>
  );
}
