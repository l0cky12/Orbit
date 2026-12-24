import type { Point, Rect } from "./geometry";

const HEAD = 15;
const SPREAD = 0.5;

const at = ({ x, y }: Point) => `${x.toFixed(1)} ${y.toFixed(1)}`;

export function ellipsePath({ x, y, width, height }: Rect): string {
  const [rx, ry] = [width / 2, height / 2];
  const half = `A${rx.toFixed(1)} ${ry.toFixed(1)} 0 1 1`;
  return `M${at({ x, y: y + ry })}${half} ${at({ x: x + width, y: y + ry })}${half} ${at({ x, y: y + ry })}Z`;
}

export function boxPath({ x, y, width, height }: Rect): string {
  const r = Math.min(8, width / 2, height / 2);
  const corner = `a${r} ${r} 0 0 1`;
  return `M${at({ x: x + r, y })}h${width - 2 * r}${corner} ${r} ${r}v${height - 2 * r}${corner} ${-r} ${r}h${2 * r - width}${corner} ${-r} ${-r}v${2 * r - height}${corner} ${r} ${-r}Z`;
}

/** A slightly bent shaft, and a head that follows the bend. */
export function arrowPaths(from: Point, to: Point): { shaft: string; head: string } {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const bend = { x: from.x + dx / 2 + dy * 0.12, y: from.y + dy / 2 - dx * 0.12 };
  const angle = Math.atan2(to.y - bend.y, to.x - bend.x);
  const size = Math.min(HEAD, Math.max(6, Math.hypot(dx, dy) / 2));
  const barb = (turn: number) => at({ x: to.x - size * Math.cos(angle + turn), y: to.y - size * Math.sin(angle + turn) });
  return { shaft: `M${at(from)}Q${at(bend)} ${at(to)}`, head: `M${barb(SPREAD)}L${at(to)}L${barb(-SPREAD)}` };
}

export function sketchPath(points: readonly Point[]): string {
  const [first, ...rest] = points;
  const last = rest.at(-1);
  if (!first || !last) return "";
  const curves = rest.slice(0, -1).map((point, i) => {
    const next = rest[i + 1] ?? last;
    return `Q${at(point)} ${at({ x: (point.x + next.x) / 2, y: (point.y + next.y) / 2 })}`;
  });
  return `M${at(first)}${curves.join("")}L${at(last)}`;
}
