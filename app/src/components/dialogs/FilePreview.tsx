import { useState } from "react";
import type { FilePreview as Previewed } from "../../core/library/types";
import { isOffice } from "../../core/attachments/office";
import { nameIn } from "../../core/library/rows";

const NO_PREVIEW = {
  too_large: "This image is too large to show here.",
  not_supported: "Skydocked cannot show this type of file.",
  damaged: "Skydocked cannot show this image.",
};

const NoPreview = ({ reason }: { reason: keyof typeof NO_PREVIEW }) => (
  <p className="file-note">{NO_PREVIEW[reason]} Save it and open it in another app.</p>
);

function ImagePreview({ src, alt }: { src: string; alt: string }) {
  const [damaged, setDamaged] = useState(false);
  if (damaged) return <NoPreview reason="damaged" />;
  return <img className="file-image" src={src} alt={alt} onError={() => setDamaged(true)} />;
}

export function FilePreview({ file, preview }: Previewed) {
  switch (preview.kind) {
    case "text":
      return (
        <>
          <pre className="file-text">{preview.text || "This file is empty."}</pre>
          {preview.truncated && <p className="file-note">This is only the start of the file. Save it to see the rest.</p>}
        </>
      );
    case "image":
      return <ImagePreview src={`data:${file.type};base64,${preview.data}`} alt={nameIn(file.path)} />;
    case "none":
      if (isOffice(file.path)) return <p className="file-note">Save to Downloads, then choose Attach files in chat to review and select local Office text.</p>;
      return <NoPreview reason={preview.reason} />;
    default:
      return preview satisfies never;
  }
}
