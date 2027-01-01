import { useEffect, useState } from "react";
import { shell } from "../../native/bridge";
import { unlock } from "./home";
import { readable } from "./state";
import { SecretField } from "./vault-form";

export function HomeUnlock() {
  const [exists, setExists] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void shell.homeVault<{ initialized: boolean }>({ action: "status" }).then(({ initialized }) => setExists(initialized))
      .catch(() => setError("Could not check Vault. Check your connection and reopen Settings."));
  }, []);
  return (
    <form className="vault home-unlock" onSubmit={(event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const data = new FormData(form);
      const password = String(data.get("passphrase"));
      if (!exists && password !== data.get("confirm")) {
        setError("The passphrases differ. Enter them again.");
        form.querySelector("input")?.focus();
        return;
      }
      setBusy(true);
      setError("");
      form.reset();
      void unlock(password).catch((cause: unknown) => {
        setError(readable(cause));
        setBusy(false);
        form.querySelector("input")?.focus();
      });
    }}>
      <h3>{exists === undefined ? "Home Vault" : exists ? "Unlock Home Vault" : "Create a Home Vault"}</h3>
      <p>Home keeps these items separate from your computer’s Vault. Bots cannot read or use them. Unlocking here locks other devices.</p>
      <p>Only continue if you trust this server. It receives your passphrase and can read these items while unlocked.</p>
      {exists === false && <p>Choose at least 8 characters. There’s no way to recover a lost passphrase.</p>}
      {exists !== undefined && <>
        <SecretField label="Vault passphrase" name="passphrase" autoComplete={exists ? "current-password" : "new-password"} minLength={8} maxLength={1000} required />
        {!exists && <SecretField label="Repeat passphrase" name="confirm" minLength={8} maxLength={1000} required />}
        <button className="pill is-solid" type="submit" disabled={busy}>{busy ? "Opening…" : exists ? "Unlock" : "Create Vault"}</button>
      </>}
      {error && <p role="alert" className="vault-trouble">{error}</p>}
    </form>
  );
}
