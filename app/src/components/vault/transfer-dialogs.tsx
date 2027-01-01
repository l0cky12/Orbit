import { useRef, useState } from "react";
import { importReader, savedText, type ImportPreview, type ImportRow, type VaultImport } from "../../core/vault";
import { saveFile } from "../../ui/actions";
import { mode } from "../../ui/session";
import { closeDialog, openDialog, toast } from "../../ui/overlay-state";
import { change, readable, vault } from "./state";
import { SecretField, VaultForm } from "./vault-form";

const SOURCES: Readonly<Record<ImportPreview["source"], string>> = { env: ".env file", "1password": "1Password export", bitwarden: "Bitwarden export", chrome: "Chrome export" };
const STATUSES: Readonly<Record<ImportRow["status"], string>> = { new: "New", changed: "Changed", duplicate: "Already saved", skipped: "Skipped" };

function FileButton({ accept, label, onChoose }: { accept: string; label: string; onChoose: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input} type="file" accept={accept} hidden data-vault-file
        onChange={({ currentTarget }) => {
          const file = currentTarget.files?.[0];
          currentTarget.value = "";
          if (file) onChoose(file);
        }}
      />
      <button type="button" className="pill is-quiet" data-action="choose-vault-file" onClick={() => input.current?.click()}>{label}</button>
    </>
  );
}

function PreviewTable({ read, onBack }: { read: VaultImport; onBack: () => void }) {
  const { source, rows } = read.preview;
  const [picked, setPicked] = useState(read.suggested);
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const usable = rows.filter(({ status }) => status === "new" || status === "changed");
  const allPicked = usable.length > 0 && usable.every(({ index }) => picked.has(index));
  const toggle = (index: number) => {
    const next = new Set(picked);
    if (!next.delete(index)) next.add(index);
    setPicked(next);
  };
  const onSave = async () => {
    setBusy(true);
    setTrouble(null);
    try {
      const saved = await change(read.save(picked));
      closeDialog();
      toast(savedText(saved));
    } catch (error) {
      setTrouble(readable(error));
      setBusy(false);
    }
  };
  const tally = (["new", "changed", "duplicate", "skipped"] as const)
    .map((status) => [rows.filter((row) => row.status === status).length, STATUSES[status].toLowerCase()] as const)
    .filter(([count]) => count > 0)
    .map(([count, word]) => `${count} ${word}`)
    .join(", ");
  return (
    <div className="vault-import">
      <p role="status">{SOURCES[source]}: {tally}</p>
      <div className="vault-rows scrolls">
        <table>
          <thead>
            <tr>
              <th scope="col">
                <input type="checkbox" aria-label="Select all" checked={allPicked} disabled={usable.length === 0} onChange={() => setPicked(new Set(allPicked ? [] : usable.map(({ index }) => index)))} />
              </th>
              <th scope="col">Name</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ index, title, detail, status, note }) => {
              const isUsable = status === "new" || status === "changed";
              return (
                <tr key={index} data-status={status}>
                  <td><input type="checkbox" id={`vault-row-${index}`} checked={picked.has(index)} disabled={!isUsable} onChange={() => toggle(index)} /></td>
                  <td>
                    <label htmlFor={`vault-row-${index}`}>
                      <b>{title}</b>
                      {detail && <small>{detail}</small>}
                    </label>
                  </td>
                  <td>
                    {STATUSES[status]}
                    {note && note !== STATUSES[status] && <small>{note}</small>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {trouble && <p className="vault-trouble" role="alert">{trouble}</p>}
      <footer className="dialog-actions">
        <button className="pill is-quiet" disabled={busy} onClick={onBack}>Back</button>
        <button className="pill is-solid" data-action="save-import" disabled={busy || picked.size === 0} onClick={() => void onSave()}>{busy ? "Saving" : `Save ${picked.size}`}</button>
      </footer>
    </div>
  );
}

function ImportDialog() {
  const [read, setRead] = useState<VaultImport | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [load] = useState(() => importReader(vault, (result) => {
    setRead(result);
    setBusy(false);
  }, (error) => {
    setTrouble(readable(error));
    setBusy(false);
  }));
  const show = (source: File | string) => {
    setBusy(true);
    setTrouble(null);
    setRead(null);
    void load(source);
  };
  if (read) return <PreviewTable key={read.id} read={read} onBack={() => setRead(null)} />;
  return (
    <div className="vault-import">
      <p>Choose a .env file, or a CSV export from 1Password, Bitwarden or Chrome. You see what is in it before anything is saved.</p>
      {mode.kind === "home" && <p>Preview sends the entire file or pasted text, including passwords, to your Home server.</p>}
      <label className="field">
        <span>Or paste its text</span>
        <textarea rows={6} spellCheck={false} autoComplete="off" placeholder="STRIPE_SECRET_KEY=..." value={text} onChange={({ target }) => setText(target.value)} />
      </label>
      {trouble && <p className="vault-trouble" role="alert">{trouble}</p>}
      <p>An export holds your passwords as plain text. Delete the file after you import it.</p>
      <footer className="dialog-actions">
        <FileButton accept=".env,.csv,.txt,text/plain,text/csv" label="Choose file" onChoose={show} />
        <button className="pill is-solid" data-action="preview-import" disabled={busy || text.trim() === ""} onClick={() => show(text)}>{busy ? "Reading" : "Preview"}</button>
      </footer>
    </div>
  );
}

export const openImport = () => openDialog({ className: "dialog-small dialog-vault is-wide", title: "Import", body: <ImportDialog /> });

const BackupForm = () => (
  <VaultForm
    confirm="Save backup" busyText="Encrypting"
    onSave={async (read) => {
      const passphrase = read("passphrase");
      if (passphrase !== read("again")) throw new Error("The two passphrases are different. Type them again.");
      const text = await vault.backUp(passphrase);
      saveFile({ name: `skydocked-vault-${new Date().toLocaleDateString("en-CA")}.json`, type: "application/json", text });
    }}
  >
    <p>Saves every entry in one encrypted file. Open it on another computer with Restore.</p>
    <SecretField label="Passphrase" name="passphrase" minLength={8} placeholder="At least 8 characters" required />
    <SecretField label="Passphrase again" name="again" required />
    <p>Keep the passphrase somewhere safe. Nobody can open the backup without it.</p>
  </VaultForm>
);

export const openBackup = () => openDialog({ className: "dialog-small dialog-vault", title: "Back up the Vault", body: <BackupForm /> });

function RestoreForm() {
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  return (
    <VaultForm
      confirm="Restore" busyText="Decrypting" disabled={!file}
      onSave={async (read) => {
        const saved = await change(vault.restore(file?.text ?? "", read("passphrase")));
        toast(`Restored the backup: ${savedText(saved)}`);
      }}
    >
      <p>Adds the entries of a backup to this Vault. It deletes nothing, and keeps the newer version of an entry.</p>
      {mode.kind === "home" && <p>Restore sends the backup and passphrase to your Home server. Restore backups containing Bot forms on your computer instead.</p>}
      <div className="vault-file">
        <span>{file ? file.name : "No file chosen"}</span>
        <FileButton accept=".json,application/json" label="Choose backup" onChoose={(chosen) => void chosen.text().then((text) => setFile({ name: chosen.name, text }))} />
      </div>
      <SecretField label="Passphrase" name="passphrase" required />
    </VaultForm>
  );
}

export const openRestore = () => openDialog({ className: "dialog-small dialog-vault", title: "Restore a backup", body: <RestoreForm /> });
