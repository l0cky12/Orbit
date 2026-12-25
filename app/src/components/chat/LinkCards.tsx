import { createContext, useContext, useEffect, useState } from "react";
import { previewable, type LinkPreview } from "../../core/links";
import { isNative, shell } from "../../native/bridge";

export const VouchedUrls = createContext<ReadonlySet<string>>(new Set());

const asked = new Map<string, Promise<LinkPreview | null>>();

function previewOf(url: string): Promise<LinkPreview | null> {
  if (!isNative) return Promise.resolve(null);
  const known = asked.get(url);
  if (known) return known;
  const answer = shell.previewLink(url).then(
    ({ preview }) => preview,
    () => {
      asked.delete(url);
      return null;
    },
  );
  asked.set(url, answer);
  return answer;
}

export function LinkCardList({ previews }: { previews: readonly LinkPreview[] }) {
  if (previews.length === 0) return null;
  return (
    <div className="link-cards">
      {previews.map(({ url, domain, title, description }) => (
        <a className="link-card" href={url} title={url} rel="noreferrer noopener" target="_blank" key={url}>
          <span className="link-card-domain">{domain}</span>
          <span className="link-card-title">{title}</span>
          {description && <span className="link-card-snippet">{description}</span>}
        </a>
      ))}
    </div>
  );
}

export function LinkCards({ md }: { md: string }) {
  const urls = previewable(md, useContext(VouchedUrls)).join("\n");
  const [previews, setPreviews] = useState<readonly LinkPreview[]>([]);
  useEffect(() => {
    let current = true;
    void Promise.all(urls ? urls.split("\n").map(previewOf) : []).then((found) => {
      const distinct = new Map(found.flatMap((preview) => (preview ? [[preview.url, preview] as const] : [])));
      if (current) setPreviews([...distinct.values()]);
    });
    return () => {
      current = false;
    };
  }, [urls]);
  return <LinkCardList previews={previews} />;
}
