import { useState } from "react";
import type { PageShare, PageView } from "../../core/pages";
import { shell, troubleOf } from "../../native/bridge";
import { copyText } from "../../ui/actions";
import { openDialog } from "../../ui/overlay-state";

function Link({ label, note, url }: { label: string; note: string; url: string }) {
  return (
    <div className="page-link">
      <b>{label}</b>
      <small>{note}</small>
      <div>
        <input readOnly value={url} aria-label={`${label} link`} onFocus={({ currentTarget }) => currentTarget.select()} />
        <button className="pill" data-action="copy-page-link" onClick={() => void copyText(url, "Copied the link")}>Copy</button>
      </div>
    </div>
  );
}

function Share({ id, first, onChange }: { id: string; first: PageShare | null; onChange: () => void }) {
  const [share, setShare] = useState(first);
  const [isBusy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const change = async (isShared: boolean) => {
    setBusy(true);
    try {
      setShare(await shell.sharePage(id, isShared));
      setTrouble(null);
      onChange();
    } catch (error) {
      setTrouble(troubleOf(error));
    }
    setBusy(false);
  };
  return (
    <>
      <p>Anyone who has the link and can reach this computer can read the latest version. They cannot change it, and they do not see your chats or earlier versions.</p>
      {share?.tailscaleUrl && <Link label="Tailscale" note="For your devices and people on your tailnet" url={share.tailscaleUrl} />}
      {share && <Link label="This computer" note="Works only in a browser on this computer" url={share.url} />}
      {share && share.tailscaleUrl === null && <p className="fine">For a link that works on other devices, turn on Tailscale and start the relay for the iPhone app.</p>}
      {trouble !== null && <p className="page-share-trouble" role="alert">{`The link could not be changed: ${trouble}`}</p>}
      <div className="card-actions">
        {share ? (
          <button className="pill is-danger" data-action="stop-sharing" disabled={isBusy} onClick={() => void change(false)}>Turn off link</button>
        ) : (
          <button className="pill is-solid" data-action="start-sharing" disabled={isBusy} onClick={() => void change(true)}>Create link</button>
        )}
      </div>
    </>
  );
}

export const openPageShare = ({ id, title, share }: PageView, onChange: () => void) =>
  openDialog({ className: "dialog-small dialog-page-share", title: `Share ${title}`, body: <Share id={id} first={share} onChange={onChange} /> });
