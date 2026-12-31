import { useEffect, useRef, useState } from "react";
import { isNative, shell } from "../../native/bridge";
import { Icon } from "../Icon";
import { Picture } from "../Picture";
import { documentPreview, hasThumbnail, isDocument, textThumbnail } from "./document-preview";
import type { Row } from "./groups";

interface Thumbnail {
  src?: string;
  duration?: string;
}

function timeLabel(seconds: number) {
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (minutes >= 60 ? Math.floor(minutes / 60) + ":" + pad(minutes % 60) : minutes) + ":" + pad(total % 60);
}

async function thumbnail(path: string, type: string): Promise<Thumbnail> {
  if (type === "Video") {
    const { data, duration } = await shell.libraryVideoThumbnail(path);
    return {
      ...(data && { src: "data:image/jpeg;base64," + data }),
      ...(duration != null && { duration: timeLabel(duration) }),
    };
  }
  if (isDocument(path)) {
    const doc = await documentPreview(path, true);
    const src = doc.kind === "page" ? doc.src : textThumbnail(type, doc.text);
    return src ? { src } : {};
  }
  const { file, preview } = await shell.previewLibraryFile(path);
  if (preview.kind === "text") {
    const src = textThumbnail(type, preview.text);
    return src ? { src } : {};
  }
  if (preview.kind !== "image") return {};
  const image = new Image();
  image.src = `data:${file.type};base64,${preview.data}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) return {};
  canvas.width = canvas.height = 96;
  const side = Math.min(image.naturalWidth, image.naturalHeight);
  context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, 96, 96);
  return { src: canvas.toDataURL() };
}

const cache = new Map<string, Promise<Thumbnail>>();
const queue = new Set<() => Promise<void>>();
let running = 0;

function drain() {
  for (const load of queue) {
    if (running >= 2) break;
    queue.delete(load);
    running++;
    void load().finally(() => {
      running--;
      drain();
    });
  }
}

export function useThumbnail({ path, type, modifiedAt, size }: Row) {
  const ref = useRef<HTMLButtonElement>(null);
  const [loaded, setLoaded] = useState<{ key: string; preview: Thumbnail }>();
  const key = path && isNative && hasThumbnail(type) ? JSON.stringify([path, modifiedAt, size, type]) : null;
  useEffect(() => {
    if (!key || !path || !ref.current) return;
    let active = true;
    const load = async () => {
      let task = cache.get(key);
      if (!task) {
        task = thumbnail(path, type).catch(() => {
          cache.delete(key);
          return {};
        });
        cache.set(key, task);
        if (cache.size > 128) cache.delete(cache.keys().next().value!);
      }
      const preview = await task;
      if (active) setLoaded({ key, preview });
    };
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        observer.disconnect();
        queue.add(load);
        drain();
      }
    }, { rootMargin: "100px 0px" });
    observer.observe(ref.current);
    return () => {
      active = false;
      observer.disconnect();
      queue.delete(load);
    };
  }, [key, path, type]);
  return { ref, preview: loaded?.key === key ? loaded.preview : undefined };
}

export function LibraryThumb({ item, src }: { item: Row; src: string | undefined }) {
  if (src || item.scene || item.type === "Video") {
    return (
      <span className="library-media" data-kind={item.type} aria-hidden="true">
        {src ? <img src={src} alt="" /> : item.scene && <Picture scene={item.scene} />}
        {item.type === "Video" && <Icon name="play" size={19} />}
      </span>
    );
  }
  const dot = item.name.lastIndexOf(".");
  const label = (dot > 0 ? item.name.slice(dot + 1) : item.type).toUpperCase();
  return (
    <span className="library-doc" data-tone={item.tone} data-type={item.type} aria-hidden="true">
      {item.type === "Audio" && <Icon name="voice" size={13} />}
      <span>{label.slice(0, 5)}</span>
    </span>
  );
}
