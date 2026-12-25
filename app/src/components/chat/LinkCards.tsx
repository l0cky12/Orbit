import { createContext, useContext, useEffect, useState } from "react";
import { previewable, type LinkPreview } from "../../core/links";
import { isNative, shell } from "../../native/bridge";

export const VouchedUrls = createContext<ReadonlySet<string>>(new Set());

export function LinkCardView({ preview: { url, domain, title, description } }: { preview: LinkPreview }) {
  return (
    <a className="link-card" href={url} title={url} rel="noreferrer noopener" target="_blank">
      <span className="link-card-domain">{domain}</span>
      <span className="link-card-title">{title}</span>
      {description && <span className="link-card-snippet">{description}</span>}
    </a>
  );
}

function LinkCard({ url }: { url: string }) {
  const [preview, setPreview] = useState<LinkPreview | null>(null);
  useEffect(() => {
    let current = true;
    shell.previewLink(url).then(
      (answer) => {
        if (current) setPreview(answer.preview);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [url]);
  return preview && <LinkCardView preview={preview} />;
}

export function LinkCards({ md }: { md: string }) {
  const urls = previewable(md, useContext(VouchedUrls));
  if (!isNative || urls.length === 0) return null;
  return (
    <div className="link-cards">
      {urls.map((url) => (
        <LinkCard url={url} key={url} />
      ))}
    </div>
  );
}
