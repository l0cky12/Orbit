import "reflect-metadata";
import { BasicConstraintsExtension, X509Certificate } from "@peculiar/x509";
import { useState } from "react";
import { troubleOf } from "../../native/bridge";
import { Row, Section } from "./setting-rows";

function readCertificate(pem: string) {
  if (!/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END CERTIFICATE-----$/.test(pem)) {
    throw new Error("Paste one PEM certificate. Private keys are not accepted.");
  }
  const certificate = new X509Certificate(pem);
  if (!certificate.getExtension(BasicConstraintsExtension)?.ca) throw new Error("This certificate is not a certificate authority.");
  return certificate;
}

function certificateDetails(pem: string) {
  try {
    const certificate = readCertificate(pem);
    return {
      name: certificate.subjectName.getField("CN").join(", ") || certificate.subject || "CA certificate",
      expiry: new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" }).format(certificate.notAfter),
    };
  } catch {
    return { name: "Unreadable certificate", expiry: "Unknown" };
  }
}

export default function PermissionCertificates({ certs, busy, save }: {
  certs: string[];
  busy: boolean;
  save(certs: string[]): Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [inspect, setInspect] = useState<string | null>(null);
  const add = async () => {
    const value = draft?.trim().replaceAll("\r\n", "\n") ?? "";
    try {
      const certificate = readCertificate(value);
      if (certs.some((pem) => pem.replace(/\s/g, "") === value.replace(/\s/g, ""))) {
        throw new Error("This certificate is already trusted.");
      }
      if (certificate.notAfter <= new Date()) throw new Error("This certificate has expired.");
      if (await save([...certs, value])) setDraft(null);
    } catch (cause) {
      setError(troubleOf(cause));
    }
  };
  return (
    <Section title="Trusted cloud certificates">
      <Row label="CA certificates" note="Trust custom certificate authorities for cloud browsers and commands. Changing certificate trust closes open cloud browser tabs.">
        <button className="pill is-quiet" disabled={busy || draft !== null} onClick={() => { setError(""); setDraft(""); }}>Add certificate</button>
      </Row>
      {certs.map((pem, index) => {
        const { name, expiry } = certificateDetails(pem);
        return (
          <div className="permission-certificate" key={pem}>
            <Row label={name} note={`Expires ${expiry}`}>
              <button className="pill is-quiet" aria-label={`Inspect ${name}`} aria-expanded={inspect === pem} onClick={() => setInspect(inspect === pem ? null : pem)}>Inspect</button>
              <button className="pill is-quiet" aria-label={`Remove ${name}`} disabled={busy} onClick={() => void save(certs.filter((_, at) => at !== index))}>Remove</button>
            </Row>
            {inspect === pem && <pre className="permission-pem">{pem}</pre>}
          </div>
        );
      })}
      {draft !== null && (
        <form className="permission-cert-editor" onSubmit={(event) => { event.preventDefault(); void add(); }}>
          <label className="field">
            <span>PEM certificate</span>
            <textarea autoFocus disabled={busy} value={draft} onChange={(event) => { setDraft(event.target.value); setError(""); }} />
          </label>
          {error && <p className="rules-trouble" role="alert">{error}</p>}
          <div>
            <button type="button" className="pill is-quiet" disabled={busy} onClick={() => setDraft(null)}>Cancel</button>
            <button className="pill" disabled={busy || !draft.trim()}>Save certificate</button>
          </div>
        </form>
      )}
    </Section>
  );
}
