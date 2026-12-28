import { useEffect, useState, type FormEvent } from "react";
import type { SiteLogins } from "../../core/browser/types";
import { isNative, shell, troubleOf } from "../../native/bridge";
import { toast } from "../../ui/overlay-state";
import { Field, textIn } from "./form";
import { Fact, Row, Section } from "./setting-rows";

const PLACES = {
  "secret-service": "They are encrypted in the keychain of this desktop.",
  "encrypted-file": "They are encrypted in the folder of agentd. The key is a file in the same folder, so whoever can read that folder can read them.",
} satisfies Record<SiteLogins["store"], string>;

function SavedLogins() {
  const [saved, setSaved] = useState<SiteLogins | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => shell.listSiteLogins().then(setSaved);
  useEffect(() => {
    load().catch((error: unknown) => setTrouble(troubleOf(error)));
  }, []);

  const change = async (request: () => Promise<void>, done: string, onDone?: () => void) => {
    setBusy(true);
    setTrouble(null);
    try {
      await request();
      onDone?.();
      toast(done);
      await load();
    } catch (error) {
      setTrouble(troubleOf(error));
    }
    setBusy(false);
  };
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const typed = new FormData(form);
    const site = textIn(typed, "site").trim();
    const login = { site, username: textIn(typed, "username"), password: textIn(typed, "password") };
    void change(() => shell.saveSiteLogin(login), `Saved the login for ${site}`, () => form.reset());
  };

  return (
    <div className="site-logins">
      <Section title="Website logins">
        {saved?.logins.map(({ site, username }) => (
          <Row key={site} label={site} note={username}>
            <button className="pill is-quiet" data-delete-login={site} aria-label={`Delete the login for ${site}`} disabled={busy} onClick={() => void change(() => shell.deleteSiteLogin(site), `Deleted the login for ${site}`)}>
              Delete
            </button>
          </Row>
        ))}
        {saved?.logins.length === 0 && <Fact label="No logins saved" value="" />}
        {!saved && !trouble && <p className="site-logins-note" role="status">Loading logins…</p>}
      </Section>
      {trouble && <p className="site-logins-trouble" role="alert">{trouble}</p>}
      <p className="site-logins-note">
        A Bot can sign in with one of these, but it never gets the password. Skydocked asks you each time. {saved && PLACES[saved.store]}
      </p>
      <form onSubmit={onSubmit}>
        <Field label="Website" name="site" placeholder="example.com" spellCheck={false} required />
        <Field label="User name" name="username" spellCheck={false} required />
        <Field label="Password" name="password" type="password" minLength={8} autoComplete="new-password" required />
        <button className="pill is-solid" disabled={busy}>Save login</button>
      </form>
    </div>
  );
}

export function WebsiteLogins() {
  if (isNative) return <SavedLogins />;
  return (
    <Section title="Website logins">
      <Fact label="Website logins need the desktop app" value="" note="There, agentd keeps them encrypted, and a Bot can sign in only when you allow it." />
    </Section>
  );
}
