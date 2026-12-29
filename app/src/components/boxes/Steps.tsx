import { useEffect, useRef, useState, type ReactNode } from "react";
import { troubleOf } from "../../native/bridge";
import { BoxIcon, Machine } from "./Machine";
import type { Directory } from "./placement";

export interface Flow {
  data: Directory;
  back: () => void;
  home: (message?: string, host?: string) => void;
}

export function Back({ back, label = "Your hosts" }: { back: () => void; label?: string }) {
  return <button className="box-text" type="button" onClick={back}><BoxIcon name="back" />{label}</button>;
}

export function Heading({ title, note, lead, children }: { title: string; note?: string; lead?: ReactNode; children?: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.closest(".settings-page")?.scrollTo(0, 0);
  }, [title]);
  return (
    <header className="box-line box-heading">
      {lead}
      <div className="box-grow">
        <h2 tabIndex={-1} ref={ref}>{title}</h2>
        {note && <small>{note}</small>}
      </div>
      {children}
    </header>
  );
}

export const Tip = ({ children, callout = false }: { children: ReactNode; callout?: boolean }) => (
  <div className={callout ? "box-tip box-callout" : "box-tip"}><BoxIcon name="info" /><div>{children}</div></div>
);

export const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="box-line box-fact"><span>{label}</span><b>{children}</b></div>
);

export const Option = ({ title, note, icon, ...input }: {
  title: string; note: string; icon: ReactNode; name: string; value: string; checked: boolean; onChange: () => void;
}) => (
  <label className="box-option">
    {icon}<span className="box-grow"><b>{title}</b><small>{note}</small></span>
    <input type="radio" {...input} />
  </label>
);

interface StepProps {
  flow: Flow;
  children: ReactNode;
  submit: (form: FormData) => void | Promise<void>;
  confirm: string;
  /** Replaces the form while the request runs, for one that can take a while. */
  busyLabel?: string;
  disabled?: boolean;
  backLabel?: string;
}

export function Step({ flow, children, submit, confirm, busyLabel, disabled, backLabel = "Your hosts" }: StepProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const send = async (form: FormData) => {
    setBusy(true);
    setError("");
    try {
      await submit(form);
    } catch (reason) {
      setError(troubleOf(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {busy && busyLabel && (
        <div className="box-working" role="status">
          <Machine local={false} /><Heading title={busyLabel} /><progress aria-label={busyLabel} />
        </div>
      )}
      <form className="box-form" hidden={busy && !!busyLabel} onSubmit={(event) => {
        event.preventDefault();
        void send(new FormData(event.currentTarget));
      }}>
        <div className="box-line box-bar">
          <Back back={flow.back} label={backLabel} />
          {backLabel !== "Your hosts" && <button type="button" className="box-text" onClick={() => flow.home()}>Your hosts</button>}
        </div>
        {children}
        {error && <p className="boxes-trouble" role="alert">{error}</p>}
        <footer className="box-line box-actions">
          <button type="button" className="box-text" onClick={flow.back}>{backLabel === "Back" ? "Back" : "Cancel"}</button>
          <button type="submit" className="pill is-solid" disabled={busy || disabled}>{confirm}</button>
        </footer>
      </form>
    </>
  );
}
