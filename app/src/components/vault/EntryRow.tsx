import { useEffect, useRef, useState, type RefObject } from "react";
import { detailOf, usageOf, type KeyEntry, type KeyPreset, type KeyTest, type LoginCode, type LoginEntry, type VaultEntry } from "../../core/vault";
import { copyText } from "../../ui/actions";
import { toast } from "../../ui/overlay-state";
import { ask } from "../dialogs/form";
import { Row } from "../dialogs/setting-rows";
import { Icon } from "../Icon";
import { vault } from "./client";
import { openEdit } from "./entry-dialogs";
import { change, readable } from "./state";

const confirmDelete = ({ id, title }: VaultEntry) =>
  ask({
    title: `Delete ${title}?`,
    text: "Your Bots can no longer use it. You can't undo this, unless you have a backup.",
    confirm: "Delete",
    danger: true,
    onSubmit: () => void change(vault.remove(id)).then(() => toast(`Deleted ${title}`), (error: unknown) => toast(readable(error))),
  });

function useOnScreen(ref: RefObject<HTMLElement | null>): boolean {
  const [isOnScreen, setOnScreen] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    const watcher = new IntersectionObserver(([entry]) => setOnScreen(entry?.isIntersecting ?? false));
    watcher.observe(ref.current);
    return () => watcher.disconnect();
  }, [ref]);
  return isOnScreen;
}

/** Asks for a new code when the old one runs out, and only while the row is on the screen. */
function CodeRow({ entry }: { entry: LoginEntry }) {
  const row = useRef<HTMLDivElement>(null);
  const isOnScreen = useOnScreen(row);
  const [shown, setShown] = useState<(LoginCode & { endsAt: number }) | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  const secondsLeft = shown ? Math.max(0, Math.ceil((shown.endsAt - now) / 1_000)) : 0;
  const needsCode = isOnScreen && secondsLeft === 0;

  useEffect(() => {
    if (!isOnScreen) return;
    const ticks = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(ticks);
  }, [isOnScreen]);
  useEffect(() => {
    if (!needsCode) return;
    let isWanted = true;
    vault.code(entry.id).then(
      (code) => {
        if (!isWanted) return;
        setNow(Date.now());
        setShown({ ...code, endsAt: Date.now() + code.secondsLeft * 1_000 });
        setTrouble(null);
      },
      (error: unknown) => isWanted && setTrouble(readable(error)),
    );
    return () => {
      isWanted = false;
    };
  }, [needsCode, entry.id, entry.updatedAt]);

  const half = Math.ceil((shown?.code.length ?? 0) / 2);
  return (
    <div className="vault-code" ref={row}>
      <span>2FA code</span>
      {trouble ? (
        <span className="vault-trouble" role="alert">{trouble}</span>
      ) : (
        <>
          <code data-code>{shown && secondsLeft > 0 ? `${shown.code.slice(0, half)} ${shown.code.slice(half)}` : "··· ···"}</code>
          <span className="vault-seconds">{secondsLeft > 0 && `${secondsLeft} s`}</span>
          <button className="pill is-quiet" disabled={secondsLeft === 0} aria-label={`Copy the 2FA code of ${entry.title}`} onClick={() => shown && void copyText(shown.code, "Copied the code")}>
            Copy
          </button>
        </>
      )}
    </div>
  );
}

function TestResult({ test }: { test: KeyTest }) {
  return <p className="vault-test" data-result={test.result} role="status">{test.message}</p>;
}

function useKeyTest(entry: KeyEntry) {
  const [state, setState] = useState<"idle" | "busy" | KeyTest>("idle");
  useEffect(() => setState("idle"), [entry.updatedAt]);
  const run = () => {
    setState("busy");
    vault.test(entry.id).then(setState, (error: unknown) => setState({ result: "unknown", message: readable(error) }));
  };
  return { state, run };
}

const Notes = ({ entry }: { entry: VaultEntry }) => (
  <>
    {detailOf(entry) && <span className="vault-detail">{detailOf(entry)}</span>}
    <span className="vault-used">{usageOf(entry)}</span>
    {entry.isWeak && <span className="vault-weak">Too short or too common for Orbit to hide if a tool prints it</span>}
  </>
);

const Buttons = ({ entry, presets }: { entry: VaultEntry; presets: readonly KeyPreset[] }) => (
  <>
    <button className="round" data-action="edit-entry" aria-label={`Edit ${entry.title}`} title="Edit" onClick={() => openEdit(entry, presets)}>
      <Icon name="edit" size={16} />
    </button>
    <button className="round" data-action="delete-entry" aria-label={`Delete ${entry.title}`} title="Delete" onClick={() => confirmDelete(entry)}>
      <Icon name="trash" size={16} />
    </button>
  </>
);

function KeyRow({ entry, presets }: { entry: KeyEntry; presets: readonly KeyPreset[] }) {
  const { state, run } = useKeyTest(entry);
  return (
    <>
      <Row label={entry.title} note={<Notes entry={entry} />}>
        {entry.provider && (
          <button className="pill is-quiet" data-action="test-key" aria-label={`Test ${entry.title}`} disabled={state === "busy"} onClick={run}>
            {state === "busy" ? "Testing" : "Test key"}
          </button>
        )}
        <Buttons entry={entry} presets={presets} />
      </Row>
      {typeof state === "object" && <TestResult test={state} />}
    </>
  );
}

export const EntryRow = ({ entry, presets }: { entry: VaultEntry; presets: readonly KeyPreset[] }) => (
  <div className="vault-entry" data-entry={entry.title}>
    {entry.category === "api_key" ? (
      <KeyRow entry={entry} presets={presets} />
    ) : (
      <Row label={entry.title} note={<Notes entry={entry} />}>
        <Buttons entry={entry} presets={presets} />
      </Row>
    )}
    {entry.category === "login" && entry.hasTotp && <CodeRow entry={entry} />}
  </div>
);
