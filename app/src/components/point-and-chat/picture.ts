import type { Rect } from "./geometry";

const LONGEST = 2000;
const QUALITY = 0.85;
const MEDIA_TYPE = "image/jpeg";

export function canvasOf(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This window cannot draw pictures.");
  return [canvas, context];
}

/** `region` is the wanted part of the picture in fractions, or null for all of it. */
export async function readPicture(png: ArrayBuffer, region: Rect | null): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(new Blob([png], { type: "image/png" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const { x, y, width, height } = region ?? { x: 0, y: 0, width: 1, height: 1 };
    const [w, h] = [image.naturalWidth, image.naturalHeight];
    const [canvas, context] = canvasOf(w * width, h * height);
    context.drawImage(image, -Math.round(w * x), -Math.round(h * y));
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A smaller copy for the model. Its annotations are fractions, so they still fit the full picture. */
export function forModel(picture: HTMLCanvasElement): { mediaType: string; data: string } {
  const scale = Math.min(1, LONGEST / Math.max(picture.width, picture.height));
  const [canvas, context] = canvasOf(picture.width * scale, picture.height * scale);
  context.imageSmoothingQuality = "high";
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  return { mediaType: MEDIA_TYPE, data: canvas.toDataURL(MEDIA_TYPE, QUALITY).split(",")[1] ?? "" };
}
