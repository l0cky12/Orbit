import { useId } from "react";
import type { Platform } from "../../core/boxes/types";

const icons = {
  server: "M3 3h18v7H3zM3 14h18v7H3zM6 6.5h1m-1 11h1m5-11h6m-6 11h6",
  monitor: "M2 4h20v13H2zM8 21h8m-4-4v4",
  cloud: "M6 19a5 5 0 0 1-.9-9.9 7 7 0 0 1 13.6 1.4A4.3 4.3 0 0 1 18 19Z",
  back: "M20 12H4m6-6-6 6 6 6",
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v6m0-10v.4",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3",
  disk: "M2 13 6 4h12l4 9v7H2ZM2 13h20M6 16.5h.2m3 0h.2",
};

export const BoxIcon = ({ name }: { name: keyof typeof icons }) => (
  <svg aria-hidden="true" className="icon" viewBox="0 0 24 24">
      <path d={icons[name]} />
    </svg>
);

export function PlatformIcon({ platform }: { platform: Platform }) {
  if (platform === "hv") return <svg viewBox="0 0 23 22" aria-hidden="true">
      <path fill="#3695f9" d="M1 2h9v9H1zM11 2h9v9h-9zM1 12h9v9H1zM11 12h9v9h-9z"/>
    </svg>;
  if (platform === "docker") return <svg viewBox="0 0 29 22" aria-hidden="true">
      <path fill="#3695f9" d="M1 11h20c2 0 2-1 2-1-1-1-1-3 0-5 2 1 3 3 3 4l3 .5c-1 2-3 3-5 3C21 19 16 21 11 21 4 21 1 17 1 11M3 7h3v3H3zM7 7h3v3H7zM11 7h3v3h-3zM15 7h3v3h-3zM7 3h3v3H7zM11 3h3v3h-3zM11 0h3v2h-3z"/>
    </svg>;
  return <BoxIcon name="server" />;
}

const Rack = ({ y }: { y: number }) => (
  <g transform={`translate(0 ${y})`}>
      <path d="M7 43 48 23l43 20-41 21Z" fill="#d9e6f8" stroke="#98afcb"/>
      <path d="M7 43v11l43 21V64Z" fill="#9db1cf"/>
      <path d="M50 64v11l41-21V43Z" fill="#486386"/>
      <path d="M10 49 46 67" stroke="#314c6f" strokeWidth="3"/>
      <path d="M14 51l4 2" stroke="#79ffd8" strokeWidth="2"/>
      <path d="M56 65v3m4-5v3m4-5v3m4-5v3m4-5v3m4-5v3m4-5v3" stroke="#233b62" strokeWidth="1.5"/>
    </g>
);

export function Machine({ local }: { local: boolean }) {
  const id = useId();
  return (
    <svg aria-hidden="true" className="box-art" viewBox="0 0 100 94"><defs><linearGradient id={id} x2=".8" y2="1"><stop stopColor="#8dddff"/><stop offset="1" stopColor="#1761e5"/></linearGradient></defs>
<path d="M1 63 46 40 99 64 53 89Z" fill="#6280b0" opacity=".18"/>
{local ? (<>
      <path d="M25 72 47 61l30 14-22 12Z" fill="#a5b9d5"/>
      <path d="M25 72v3l30 15 22-12v-3L55 87Z" fill="#587293"/>
      <path d="M43 50v20l15 8V55" fill="#6b88ac"/>
      <path d="M8 9 15 5l76 35v44l-7 4Z" fill="#90a6c7"/>
      <path d="M8 9 84 44v44L8 53Z" fill="#243c5b"/>
      <path d="M12 15 80 46v35L12 50Z" fill={`url(#${id})`}/>
      <path d="M34 32 56 42v21L34 53Z" fill="#e7f7ff"/>
      <path d="M45 36v23M33 42l24 11" stroke="#448cec" strokeWidth="2"/></>) : (<>
<Rack y={10} /><Rack y={-4} />
      <path d="M24 34 49 22 75 34 50 47Z" fill="#3869be" opacity=".2"/><g stroke="#b7ddff" strokeWidth="1">
      <path d="M26 13 49 2l24 11-23 12Z" fill="#80ccff"/>
      <path d="M26 13v25l24 12V25Z" fill={`url(#${id})`}/>
      <path d="M50 25v25l23-12V13Z" fill="#205ec7"/>
      <path d="M33 24v10l10 5V29z" fill="#e4f6ff"/>
      <path d="M56 30l11-6m-11 11 8-4" strokeWidth="2"/>
    </g></>)}
</svg>
  );
}
