import { useEffect, useMemo } from "react";
import { createStore, useStore } from "../../lib/store";
import { copyText, saveFile } from "../../ui/actions";
import { Icon } from "../Icon";
import { artifactFile, frameDocument, FRAME_SANDBOX, type Artifact } from "./artifact";
import { sanitizeSvg } from "./sanitize-svg";

const panel = createStore<{ readonly shown: Artifact | null; readonly source: boolean }>({ shown: null, source: false });

export const openArtifact = (shown: Artifact) => panel.set({ shown, source: false });
export const closeArtifact = () => panel.set({ shown: null });

const TITLES = { html: "HTML preview", svg: "SVG preview" } as const;

function Rendered({ shown: { kind, code } }: { shown: Artifact }) {
  const page = useMemo(() => {
    const body = kind === "svg" ? sanitizeSvg(code) : code;
    return body === null ? null : frameDocument(kind, body);
  }, [kind, code]);
  if (page === null) return <p className="artifact-empty">This SVG has no drawing Orbit can show.</p>;
  return <iframe className="artifact-frame" title={TITLES[kind]} sandbox={FRAME_SANDBOX} srcDoc={page} />;
}

export function ArtifactPanel({ botId }: { botId: string }) {
  const shown = useStore(panel, (state) => state.shown);
  const source = useStore(panel, (state) => state.source);
  useEffect(() => closeArtifact, [botId]);
  if (!shown) return null;
  return (
    <aside className="artifact" id="artifact" aria-label={TITLES[shown.kind]}>
      <header className="artifact-head">
        <div className="artifact-views" role="group" aria-label="View">
          <button className="pill" aria-pressed={!source} onClick={() => panel.set({ source: false })}>Preview</button>
          <button className="pill" aria-pressed={source} data-action="artifact-source" onClick={() => panel.set({ source: true })}>Source</button>
        </div>
        <button className="round" data-action="copy-artifact" aria-label="Copy" onClick={() => void copyText(shown.code, "Copied code")}>
          <Icon name="copy" size={16} />
        </button>
        <button className="round" data-action="download-artifact" aria-label="Download" onClick={() => saveFile(artifactFile(shown))}>
          <Icon name="download" size={16} />
        </button>
        <button className="round" data-action="close-artifact" aria-label="Close preview" onClick={closeArtifact}>
          <Icon name="close" size={16} />
        </button>
      </header>
      {source ? <pre className="artifact-source"><code>{shown.code}</code></pre> : <Rendered shown={shown} />}
    </aside>
  );
}
