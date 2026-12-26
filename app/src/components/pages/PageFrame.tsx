import type { PageView } from "../../core/pages";

// Only desktop embeds need space for the composer. Keep shared and exported HTML intact.
const layout = `
:root[data-theme="dark"] { --surface: #1f1f1f; --card: #1f1f1f; --line: #393939; }
:root[data-theme="light"] { --surface: white; }
main { max-width: 1500px; padding: 28px clamp(20px, 7.7vw, 112px) 180px; }
main > header p { display: none; }
main > header { margin-bottom: 18px; }
h1, h2, h3 { font-weight: 600; }
h1 { font-size: clamp(24px, 2.2vw, 32px); }
h2 { font-size: clamp(20px, 1.8vw, 24px); }
.tile { display: flex; flex-direction: column; background: none; border: 0; padding: 0; }
.tile dd { display: contents; }
.tile strong { order: -1; font-weight: 500; font-size: 24px; }
.tile dt { color: var(--text); font-size: 14px; }
blockquote { padding: 12px 16px; border: none; border-radius: 10px; background: color-mix(in srgb, #ffa000 16%, transparent); color: #854900; }
:root[data-theme="dark"] blockquote { color: #ffc266; }
blockquote p { margin: 0; }
blockquote p + p { margin-top: 4px; }
@media (min-width: 960px) {
  figure.chart:has(+ .table) { float: left; width: 49%; }
  figure.chart + .table { width: 49%; margin-left: auto; }
  figure.chart + .table + * { clear: both; }
}
`;

const previewLayout = `
html { overflow: hidden; }
main { padding: 32px 5.6%; }
body { font-size: 14px; }
h1 { font-size: 26px; }
.tile strong { font-size: 21px; }
@media (min-width: 600px) { .kpi dl { grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); } }
`;

export function PageFrame({ page, preview = false }: { page: PageView; preview?: boolean }) {
  const html = page.html.replace("</style>", `${layout}${preview ? previewLayout : ""}</style>`);
  return (
    <iframe
      className={preview ? "page-preview" : "page-frame"}
      title={page.title}
      sandbox={preview ? "" : "allow-popups allow-popups-to-escape-sandbox"}
      tabIndex={preview ? -1 : 0}
      srcDoc={html}
    />
  );
}
