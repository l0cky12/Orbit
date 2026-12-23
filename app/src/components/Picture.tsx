import type { FileRef, Scene } from "../core/types";
import { cssVars } from "./Avatar";

const bar = (x: number, h: number, tone: string) => `<rect x="${x}" y="${84 - h}" width="13" height="${h}" rx="3" fill="${tone}"/>`;

const scenes = {
  coast: `<rect width="160" height="100" fill="#bcd9e6"/><circle cx="118" cy="30" r="11" fill="#fff3d6"/>
    <path d="M0 58q30-26 62-10t98-14v66H0z" fill="#7fa8a0"/><path d="M0 72q44-18 86-4t74-6v38H0z" fill="#3d6f7c"/>
    <path d="M8 84h96l10-7h38" stroke="#f4efe4" stroke-width="2.5" fill="none"/><path d="M22 79h34v5H22zM60 79h28v5H60z" fill="#c8533b"/>`,
  berth: `<rect width="160" height="100" fill="#2b2f45"/><rect x="92" y="14" width="52" height="38" rx="6" fill="#0f1428"/>
    <circle cx="128" cy="26" r="5" fill="#f3e6bd"/><path d="M92 46l18-12 12 8 22-12v16a6 6 0 0 1-6 6H98a6 6 0 0 1-6-6z" fill="#1f2a4a"/>
    <rect x="0" y="66" width="160" height="34" fill="#6e4c3a"/><rect x="8" y="58" width="144" height="20" rx="8" fill="#d8d2c4"/>
    <rect x="14" y="48" width="38" height="18" rx="7" fill="#f6f2e8"/><path d="M62 58h90v14H62z" fill="#a8563f"/><circle cx="26" cy="22" r="9" fill="#f5b95a"/>`,
  dawn: `<rect width="160" height="100" fill="#f2b59a"/><rect width="160" height="46" fill="#e58f86"/><circle cx="60" cy="54" r="17" fill="#ffe3b0"/>
    <path d="M0 60l28-20 22 14 32-26 30 24 22-12 26 18v42H0z" fill="#8a5a74"/><path d="M0 78h160v22H0z" fill="#4c3a5a"/><path d="M44 82h34M36 90h50" stroke="#f2b59a" stroke-width="2"/>`,
  chart: `<rect width="160" height="100" fill="#f4f1fb"/><path d="M18 84h126M18 62h126M18 40h126M18 18h126" stroke="#ddd5f0"/>
    ${bar(28, 58, "#7343cf")}${bar(46, 44, "#b79df0")}${bar(76, 48, "#7343cf")}${bar(94, 30, "#b79df0")}${bar(122, 40, "#7343cf")}`,
  plan: `<rect width="160" height="100" fill="#eef2ee"/><rect x="14" y="12" width="132" height="76" rx="5" fill="none" stroke="#5c7a68" stroke-width="2.5"/>
    ${[40, 80, 120].map((x) => `<circle cx="${x}" cy="50" r="13" fill="#a9c7b5"/>${[0, 1, 2, 3, 4, 5].map((i) => `<circle cx="${(x + 18 * Math.cos(i)).toFixed(1)}" cy="${(50 + 18 * Math.sin(i * 1.047)).toFixed(1)}" r="3.2" fill="#5c7a68"/>`).join("")}`).join("")}`,
};

/** One of the drawn placeholder pictures. */
export function Picture({ scene }: { scene: Scene }) {
  return (
    <svg
      className="picture"
      viewBox="0 0 160 100"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: scenes[scene] }}
    />
  );
}

export function FileThumb({ tone = "blue", scene }: Pick<FileRef, "tone"> & { scene?: Scene | undefined }) {
  if (scene) {
    return (
      <span className="file-thumb">
        <Picture scene={scene} />
      </span>
    );
  }
  return (
    <span className="file-thumb is-doc" style={cssVars({ "--tone": `var(--bot-${tone})` })}>
      <svg viewBox="0 0 40 34" aria-hidden="true">
        <rect x="7" y="8" width="26" height="4" rx="2" fill="currentColor" opacity=".32" />
        <rect x="7" y="16" width="18" height="4" rx="2" fill="currentColor" opacity=".32" />
        <rect y="25" width="40" height="9" fill="var(--tone)" />
      </svg>
    </span>
  );
}
