import { mode } from "../../ui/session";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { addressLine, hostOf, usageOf, type KeyEntry, type KeyPreset, type KeyTest, type LoginCode, type LoginEntry, type VaultEntry } from "../../core/vault";
import { copyText } from "../../ui/actions";
import { closeDialog, openDialog, toast } from "../../ui/overlay-state";
import { ask } from "../dialogs/form";
import { Icon } from "../Icon";
import { openEdit } from "./entry-dialogs";
import { change, readable, vault } from "./state";

const confirmDelete = ({ id, title }: VaultEntry) =>
  ask({
    className: "dialog-small vault-delete",
    title: `Delete ${title}?`,
    text: mode.kind === "home" ? "This removes the item from Home on every device. You’ll need a backup to restore it." : "Your Bots can no longer use it. You can't undo this, unless you have a backup.",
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

export const entryIcons = { login: "key", card: "card", api_key: "environment", contact: "contact" } as const;

function KeyCheck({ entry }: { entry: KeyEntry }) {
  const { state, run } = useKeyTest(entry);
  return (
    <div className="vault-key-check">
      <button className="pill is-quiet" data-action="test-key" disabled={state === "busy"} onClick={run}>
        {state === "busy" ? "Testing" : "Test key"}
      </button>
      {typeof state === "object" && <TestResult test={state} />}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return children ? <div><dt>{label}</dt><dd>{children}</dd></div> : null;
}

const mask = <span className="vault-mask" aria-label="Hidden">••••••••••••••</span>;

function Fields({ entry }: { entry: VaultEntry }) {
  switch (entry.category) {
    case "api_key":
      return (
        <>
          <Fact label="Variable"><code>{entry.title}</code></Fact>
          <Fact label="Value">{mask}</Fact>
        </>
      );
    case "login":
      return (
        <>
          <Fact label="Website">{entry.url}</Fact>
          <Fact label="Username">{entry.username}</Fact>
          <Fact label="Password">{mask}</Fact>
        </>
      );
    case "card":
      return (
        <>
          <Fact label="Name on card">{entry.cardholder}</Fact>
          <Fact label="Card number">•••• {entry.last4}</Fact>
          <Fact label="Expires">{entry.expiry}</Fact>
          <Fact label="Billing ZIP">{entry.billingZip}</Fact>
        </>
      );
    case "contact":
      return (
        <>
          <Fact label="Full name">{entry.title}</Fact>
          <Fact label="Address">{entry.shipping && addressLine(entry.shipping)}</Fact>
          {entry.billing && (!entry.shipping || addressLine(entry.billing) !== addressLine(entry.shipping)) && (
            <Fact label="Billing address">{addressLine(entry.billing)}</Fact>
          )}
          <Fact label="Phone">{entry.phone}</Fact>
          <Fact label="Email">{entry.email}</Fact>
        </>
      );
  }
}

interface EntryProps {
  entry: VaultEntry;
  presets: readonly KeyPreset[];
}

function EntryDetails({ entry, presets }: EntryProps) {
  return (
    <div className="vault-details">
      <dl><Fields entry={entry} /></dl>
      {entry.category === "login" && entry.hasTotp && <CodeRow entry={entry} />}
      {entry.category === "api_key" && entry.provider && <KeyCheck entry={entry} />}
      {entry.lastUsed && <p className="vault-used">{usageOf(entry)}</p>}
      {mode.kind !== "home" && entry.isWeak && <p className="vault-weak">Too short or too common for Skydocked to hide if a tool prints it</p>}
      <footer>
        <button data-action="delete-entry" onClick={() => { closeDialog(); confirmDelete(entry); }}>Remove</button>
        <button className="pill is-quiet" data-action="edit-entry" onClick={() => { closeDialog(); openEdit(entry, presets); }}>Edit</button>
        <button autoFocus className="pill is-solid" onClick={closeDialog}>Done</button>
      </footer>
    </div>
  );
}

function subtitle(entry: VaultEntry) {
  switch (entry.category) {
    case "login": return entry.username || hostOf(entry.url);
    case "card": return entry.cardholder;
    case "contact": return entry.email || entry.phone;
    case "api_key": return "";
  }
}

export function EntryRow({ entry, presets }: EntryProps) {
  const icon = entryIcons[entry.category];
  const service = entry.category === "api_key" && presets.find(({ id }) => id === entry.provider);
  const name = service ? `${service.label} API key` : entry.title;
  const detail = service ? entry.title : subtitle(entry);
  const show = () => openDialog({
    title: entry.title, icon, className: "vault-view", body: <EntryDetails entry={entry} presets={presets} />,
  });
  return (
    <button className="vault-entry" data-entry={entry.title} onClick={show} aria-haspopup="dialog">
      <span className="vault-icon"><Icon name={icon} size={16} /></span>
      <span className="vault-name">
        <span>{name}</span>
        {detail && <small>{service ? <code>{detail}</code> : detail}</small>}
        {mode.kind !== "home" && entry.isWeak && <small className="vault-weak">Weak secret</small>}
      </span>
      <Icon name="chevronRight" size={14} />
    </button>
  );
}
