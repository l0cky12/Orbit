import { useEffect, useRef, useState } from "react";
import type { BrowserSetup as Setup } from "../../core/browser/types";
import { agentdCall } from "../../native/agentd-call";
import { isNative, shell, troubleOf } from "../../native/bridge";
import "./browser-setup.css";

const CHECK_MS = 1_000;
const megabytes = (bytes: number) => Math.round(bytes / 1_000_000);
const ask = (install: boolean) => (isNative ? shell.browserSetup(install) : agentdCall("/v1/browser/setup")<Setup>(install ? "POST" : "GET", ""));

/** Offers the browser that Bots need. `onReady` runs once it can be used. */
export function BrowserSetup({ onReady }: { onReady?: () => void }) {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [turn, setTurn] = useState({ install: false });
  const ready = useRef(onReady);
  useEffect(() => { ready.current = onReady; });

  useEffect(() => {
    let isHere = true;
    let timer: number | undefined;
    const check = async (install: boolean) => {
      try {
        const next = await ask(install);
        if (!isHere) return;
        setSetup(next);
        setTrouble(null);
        if (next.state === "ready") ready.current?.();
        if (next.state === "installing") timer = window.setTimeout(() => void check(false), CHECK_MS);
      } catch (error) {
        if (isHere) setTrouble(troubleOf(error));
      }
    };
    void check(turn.install);
    return () => {
      isHere = false;
      clearTimeout(timer);
    };
  }, [turn]);

  if (trouble) {
    return (
      <div className="browser-setup">
        <p role="alert">{trouble}</p>
        <button type="button" className="pill" onClick={() => setTurn({ install: false })}>Check again</button>
      </div>
    );
  }
  if (!setup || setup.state === "ready") return <p className="browser-setup" role="status">Checking the browser…</p>;
  if (setup.state === "unsupported") {
    return <p className="browser-setup" role="status">Install Chrome or Chromium on this computer and restart Skydocked. After that, Bots can open web pages.</p>;
  }
  if (setup.state === "installing") return <Installing received={setup.received} total={setup.total} />;
  return (
    <div className="browser-setup">
      {setup.state === "failed" && <p role="alert">{setup.error}</p>}
      <p>
        Bots need a browser of their own. Skydocked downloads Google Chrome from Google (about 150 MB) and keeps it up to date.
        It stays separate from the browser you use. <a href="https://www.google.com/chrome/terms/" target="_blank" rel="noreferrer">Chrome terms</a>
      </p>
      <button type="button" className="pill is-solid" data-action="browser-setup" onClick={() => setTurn({ install: true })}>
        {setup.state === "failed" ? "Try again" : "Set up browser"}
      </button>
    </div>
  );
}

function Installing({ received, total }: { received: number; total: number }) {
  const percent = total > 0 ? Math.floor((received / total) * 100) : 0;
  const isUnpacking = total > 0 && received >= total;
  return (
    <div className="browser-setup">
      <p role="status">{isUnpacking ? "Installing and checking the browser…" : "Downloading the browser…"}</p>
      <div className="meter" role="progressbar" aria-label="Browser download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <i style={{ width: `${percent}%` }} />
      </div>
      {total > 0 && !isUnpacking && <p>{megabytes(received)} of {megabytes(total)} MB</p>}
    </div>
  );
}
