export const LIGHT = {
  surface: '#fcfcfc', card: '#ffffff', line: '#e8e8e8', text: '#1c1c1c', soft: '#5f5f5f', link: '#1067d8', code: '#f5f5f5', good: '#006c10', bad: '#c02f30',
  s1: '#257de0', s2: '#f47230', s3: '#00b894', s4: '#f2a600', s5: '#ee7fac', s6: '#008a17', s7: '#6a4ce2', s8: '#ec4647',
};
export const DARK: typeof LIGHT = {
  surface: '#121212', card: '#1b1b1b', line: '#2b2b2b', text: '#f5f5f5', soft: '#acacac', link: '#6ba6fb', code: '#1b1b1b', good: '#4cc765', bad: '#ff7474',
  s1: '#338ced', s2: '#e76624', s3: '#00a888', s4: '#d28e05', s5: '#e24d8b', s6: '#0aac23', s7: '#9887ef', s8: '#eb6263',
};

const variables = (colors: typeof LIGHT) => Object.entries(colors).map(([name, color]) => `--${name}: ${color};`).join(' ');
const dark = (root: string) => `${root} { color-scheme: dark; ${variables(DARK)} }
${root} .drawing .in-light { display: none; }
${root} .drawing .in-dark { display: block; }`;

const slots = Array.from({ length: 8 }, (_, index) => index + 1)
  .map(
    (slot) => `.fill-${slot} { fill: var(--s${slot}); } .stroke-${slot} { stroke: var(--s${slot}); } .back-${slot} { background: var(--s${slot}); }
.chart:has(.show-${slot}:not(:checked)) .only-${slot} { display: none; }`,
  )
  .join('\n');

export const STYLE = `
:root { color-scheme: light; ${variables(LIGHT)} }
.drawing .in-dark { display: none; }
${dark(':root[data-theme="dark"]')}
@media (prefers-color-scheme: dark) {
${dark(':root[data-theme="auto"]')}
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--surface); color: var(--text); font: 16px/1.6 Inter, system-ui, -apple-system, sans-serif; overflow-wrap: anywhere; }
main { max-width: 800px; margin: 0 auto; padding: 24px 20px 64px; }
main > header { margin-bottom: 24px; }
main > header p { margin: 4px 0 0; color: var(--soft); font-size: 13px; }
h1, h2, h3, h4, h5, h6 { margin: 1.6em 0 0.5em; line-height: 1.3; text-wrap: balance; }
h1 { font-size: 28px; letter-spacing: -0.02em; } h2 { font-size: 21px; letter-spacing: -0.015em; } h3 { font-size: 17px; } h4, h5, h6 { font-size: 15px; }
main > header h1, main > :first-child { margin-top: 0; }
p, ul, ol, blockquote, pre, figure, .table { margin: 0 0 1em; }
ul, ol { padding-left: 1.5em; } li + li { margin-top: 0.25em; }
a { color: var(--link); text-underline-offset: 2px; }
blockquote { padding-left: 14px; border-left: 3px solid var(--line); color: var(--soft); }
hr { margin: 2em 0; border: 0; border-top: 1px solid var(--line); }
code { padding: 0.15em 0.35em; border-radius: 5px; background: var(--code); font: 0.875em/1.5 ui-monospace, "SF Mono", monospace; }
pre { padding: 12px 14px; overflow-x: auto; border: 1px solid var(--line); border-radius: 12px; background: var(--code); }
pre code { padding: 0; background: none; overflow-wrap: normal; }
.table { overflow-x: auto; border: 1px solid var(--line); border-radius: 12px; }
table { width: 100%; border-collapse: collapse; font-size: 14px; line-height: 1.45; overflow-wrap: normal; }
th, td { padding: 9px 14px; text-align: left; vertical-align: top; } th { font-weight: 600; }
thead th { color: var(--soft); font-size: 13px; }
tbody tr { border-top: 1px solid var(--line); }
.number { text-align: right; font-variant-numeric: tabular-nums; }
figure { padding: 16px; border: 1px solid var(--line); border-radius: 16px; background: var(--card); }
figcaption { margin-bottom: 10px; font-size: 15px; font-weight: 600; } figcaption small { color: var(--soft); font-weight: 400; }
summary { width: fit-content; color: var(--soft); font-size: 13px; cursor: pointer; }
details[open] summary { margin-bottom: 8px; } details > :last-child { margin-bottom: 0; }
summary:focus-visible, a:focus-visible, .legend :focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
.scroll { overflow-x: auto; } .drawing img { max-width: 100%; height: auto; margin: 0 auto 10px; } .in-light { display: block; }
.problem { color: var(--soft); font-size: 13px; }
.legend { display: flex; flex-wrap: wrap; gap: 4px 16px; margin-bottom: 8px; color: var(--soft); font-size: 13px; }
.legend label { display: inline-flex; align-items: center; gap: 6px; min-height: 28px; cursor: pointer; }
.legend input { position: absolute; opacity: 0; } .legend label:has(:focus-visible) { outline: 2px solid var(--link); outline-offset: 2px; border-radius: 6px; }
.legend i, .donut i { flex: none; width: 10px; height: 10px; border-radius: 3px; }
.legend label:has(input:not(:checked)) { text-decoration: line-through; } .legend label:has(input:not(:checked)) i { opacity: 0.25; }
svg text { fill: var(--soft); font: 12px Inter, system-ui, -apple-system, sans-serif; }
.plot { display: block; width: 100%; height: auto; margin-bottom: 8px; } .narrow { display: none; }
.grid, .axis { stroke: var(--line); } .axis { stroke: var(--soft); stroke-opacity: 0.5; }
.line { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; } .wash { opacity: 0.12; } .dot { stroke: var(--card); stroke-width: 2; }
svg .caption { fill: var(--text); font-weight: 600; }
.hit, .part { outline: none; } .slot { fill: transparent; } .hit:focus-visible .slot { stroke: var(--link); stroke-width: 2; }
.tip { visibility: hidden; pointer-events: none; } .hit:hover .tip, .hit:focus .tip { visibility: visible; }
.cross { stroke: var(--soft); } .box { fill: var(--card); stroke: var(--line); } svg .heading, svg .value { fill: var(--text); font-weight: 600; }
.donut { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 28px; margin-bottom: 10px; } .donut svg { width: 200px; flex: none; }
.donut ul { flex: 1; min-width: 180px; margin: 0; padding: 0; list-style: none; font-size: 14px; }
.donut li { display: flex; align-items: center; gap: 8px; } .donut b { margin-left: auto; font-variant-numeric: tabular-nums; }
.ring { fill: none; stroke-width: 26; } svg .figure { fill: var(--text); font-size: 22px; font-weight: 600; }
.named { visibility: hidden; } .part:is(:hover, :focus) .named { visibility: visible; } .donut:has(.part:is(:hover, :focus)) .total { visibility: hidden; }
.donut:has(.part:hover) .part:not(:hover) .named { visibility: hidden; } .part:focus-visible .ring { stroke-width: 32; }
.kpi { padding: 0; border: 0; background: none; } .kpi dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin: 0; }
.tile { padding: 14px 16px; border: 1px solid var(--line); border-radius: 16px; background: var(--card); } .tile dt { color: var(--soft); font-size: 13px; } .tile dd { margin: 2px 0 0; }
.tile strong { display: block; font-size: 25px; line-height: 1.3; letter-spacing: -0.02em; }
.change { margin: 2px 0 0; color: var(--soft); font-size: 13px; } .change b { font-weight: 600; } .good { color: var(--good); } .bad { color: var(--bad); }
.spark { display: block; width: 100%; height: 28px; margin-top: 8px; } .spark polyline { fill: none; stroke: var(--s1); stroke-width: 2; vector-effect: non-scaling-stroke; stroke-linejoin: round; }
${slots}
@media (max-width: 560px) { .drawing img { max-width: none; } main { padding: 16px 16px 48px; } .wide { display: none; } .narrow { display: block; } figure:not(.kpi) { padding: 14px 12px; } h1 { font-size: 24px; } .kpi dl { grid-template-columns: repeat(2, minmax(0, 1fr)); } .tile { padding: 12px; } .tile strong { font-size: 21px; } }
@media print { figure, .tile, tr { break-inside: avoid; } }
`;
