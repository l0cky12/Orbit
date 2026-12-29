import type { Chart, Kpi } from './blocks.js';
import { escapeHtml } from './html.js';


type Series = Chart['series'][number];
/** The plot inside the drawing. Each label has a `band` of it, and `center` gives the middle of one. */
type Frame = { width: number; left: number; right: number; top: number; bottom: number; band: number; center: (at: number) => number; y: (value: number) => number };

/** Both sizes are in the page, and the style sheet shows the one that fits. Text in a scaled drawing would be too small on a phone. */
const SIZES = [
  { name: 'wide', width: 680, height: 270 },
  { name: 'narrow', width: 340, height: 230 },
] as const;
const CHARACTER = 6.6;
const TIP_LINE = 17;
/** Wider than most fonts need, because a name must not run into its value in any of them. */
const TIP_CHARACTER = 7.4;
const MAX_BAR = 24;
const GAP = 2;

const plain = (digits: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: digits, signDisplay: 'negative' });
/** The first format takes 13 ms, and agentd loads this file at each launch. So each one waits for a chart. */
function onUse(make: () => Intl.NumberFormat): (value: number) => string {
  let made: Intl.NumberFormat | undefined;
  return (value) => (made ??= make()).format(value);
}
const full = onUse(() => plain(2));
const compact = onUse(() => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1, signDisplay: 'negative' }));
const tiny = onUse(() => new Intl.NumberFormat('en-US', { maximumSignificantDigits: 3 }));
const isTiny = (value: number) => value !== 0 && Math.abs(value) < 1;

const isCurrency = (unit: string) => /^\p{Sc}$/u.test(unit);
const isOnAxis = (unit: string) => unit === '%' || isCurrency(unit);
function withUnit(text: string, unit: string): string {
  if (isCurrency(unit)) return text.startsWith('-') ? `-${unit}${text.slice(1)}` : unit + text;
  return unit === '' || unit === '%' ? text + unit : `${text} ${unit}`;
}
const exact = (value: number | null | undefined, unit: string) => (value == null ? 'no data' : withUnit((isTiny(value) ? tiny : full)(value), unit));
const short = (value: number, unit: string) => (Math.abs(value) >= 10_000 ? withUnit(compact(value), unit) : exact(value, unit));

/** Compact labels, unless two ticks would then have the same one. */
function tickLabels(ticks: readonly number[], unit: string): string[] {
  const step = (ticks[1] ?? 1) - (ticks[0] ?? 0);
  const digits = Math.min(20, Math.max(0, 1 - Math.floor(Math.log10(step))));
  const isLarge = ticks.some((tick) => Math.abs(tick) >= 10_000);
  const labels = ticks.map((tick) => isLarge ? compact(tick) : plain(digits).format(tick));
  const isDistinct = new Set(labels).size === ticks.length;
  return (isDistinct ? labels : ticks.map((tick) => plain(digits).format(tick))).map((label) => withUnit(label, isOnAxis(unit) ? unit : ''));
}
const px = (value: number) => String(Math.round(value * 100) / 100);
const clipped = (text: string, characters: number) => ([...text].length > characters ? `${[...text].slice(0, Math.max(1, characters - 1)).join('')}…` : text);
const text = (x: number, y: number, content: string, more = '') => `<text x="${px(x)}" y="${px(y)}"${more}>${escapeHtml(content)}</text>`;

function ticksFor(low: number, high: number): number[] {
  const span = high - low || Math.abs(high) || 1;
  const rough = span / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = power * ([1, 2, 2.5, 5, 10].find((size) => size * power >= rough) ?? 10);
  const first = Math.floor(low / step);
  const last = Math.max(Math.ceil(high / step), first + 1);
  return Array.from({ length: last - first + 1 }, (_, index) => (first + index) * step);
}

function rangeOf({ type, stacked, labels, series }: Chart): [number, number] {
  const totals = stacked ? labels.map((_, at) => series.reduce((sum, { values }) => sum + (values[at] ?? 0), 0)) : [];
  const values = [...series.flatMap((one) => one.values.filter((value) => value !== null)), ...totals];
  const all = type === 'line' && values.length > 0 ? values : [...values, 0];
  return [Math.min(...all), Math.max(...all)];
}

/** Rounds the end that carries the value, and keeps the end on the baseline square. */
function bar(x: number, width: number, base: number, end: number, slot: number, rounded = true): string {
  const size = Math.abs(base - end);
  if (size === 0) return '';
  const radius = rounded ? Math.min(4, width / 2, size) : 0;
  const inward = end < base ? radius : -radius;
  return `<path class="fill-${slot}" d="M${px(x)} ${px(base)}V${px(end + inward)}Q${px(x)} ${px(end)} ${px(x + radius)} ${px(end)}H${px(x + width - radius)}Q${px(x + width)} ${px(end)} ${px(x + width)} ${px(end + inward)}V${px(base)}Z"/>`;
}

function bars({ labels, series, stacked }: Chart, { band, center, y }: Frame): string[] {
  const across = stacked ? 1 : series.length;
  const share = (band * 0.72) / across;
  const gap = Math.min(GAP, share / 4);
  const width = Math.min(MAX_BAR, share - gap);
  const group = width * across + gap * (across - 1);
  const base = labels.map(() => 0);
  return series.map(({ values }, slot) =>
    values
      .map((value, at) => {
        if (value === null) return '';
        const x = center(at) - group / 2 + (stacked ? 0 : slot * (width + gap));
        if (!stacked) return bar(x, width, y(0), y(value), slot + 1);
        const from = base[at] ?? 0;
        base[at] = from + value;
        const isTop = series.slice(slot + 1).every((above) => !above.values[at]);
        const start = y(from) - (from > 0 ? GAP : 0);
        return bar(x, width, start, Math.min(start, y(from + value)), slot + 1, isTop);
      })
      .join(''),
  );
}

function lines({ type, series }: Chart, { center, y }: Frame): string[] {
  return series.map(({ values }, slot) => {
    const runs: { x: number; y: number }[][] = [[]];
    for (const [at, value] of values.entries()) {
      if (value === null) runs.push([]);
      else runs.at(-1)?.push({ x: center(at), y: y(value) });
    }
    const drawn = runs.filter((run) => run.length > 0);
    const path = (run: { x: number; y: number }[]) => run.map((point, at) => `${at === 0 ? 'M' : 'L'}${px(point.x)} ${px(point.y)}`).join('');
    const wash = type === 'area' ? drawn.map((run) => `<path class="wash fill-${slot + 1}" d="${path(run)}L${px(run.at(-1)?.x ?? 0)} ${px(y(0))}L${px(run[0]?.x ?? 0)} ${px(y(0))}Z"/>`).join('') : '';
    const alone = drawn.filter((run) => run.length === 1).flat();
    const dots = [...alone, ...(drawn.at(-1)?.slice(-1) ?? [])].map((point) => `<circle class="dot fill-${slot + 1}" cx="${px(point.x)}" cy="${px(point.y)}" r="4"/>`).join('');
    return `${wash}<path class="line stroke-${slot + 1}" d="${drawn.map(path).join('')}"/>${dots}`;
  });
}

function tooltip({ series, unit }: Chart, { width: full, top, bottom }: Frame, { label, at, middle }: { label: string; at: number; middle: number }): string {
  const rows = series.map(({ name, values }) => ({ name: clipped(name, 22), value: exact(values[at], unit) }));
  const heading = clipped(label, 30);
  const longest = Math.max(heading.length * TIP_CHARACTER, ...rows.map(({ name, value }) => (name.length + value.length + 2) * TIP_CHARACTER + 14));
  const width = Math.min(full, longest + 20);
  const left = Math.max(0, Math.min(full - width, middle > full / 2 ? middle - width - 10 : middle + 10));
  const lines = rows.map(({ name, value }, slot) => {
    const line = top + TIP_LINE * (slot + 2);
    const swatch = `<rect class="fill-${slot + 1}" x="${px(left + 10)}" y="${px(line - 8)}" width="8" height="8" rx="2"/>`;
    return `<g class="only-${slot + 1}">${swatch}${text(left + 24, line, name)}${text(left + width - 10, line, value, ' class="value" text-anchor="end"')}</g>`;
  });
  const box = `<rect class="box" x="${px(left)}" y="${top}" width="${px(width)}" height="${TIP_LINE * (rows.length + 1) + 12}" rx="8"/>`;
  return `<g class="tip"><path class="cross" d="M${px(middle)} ${top}V${px(bottom)}"/>${box}${text(left + 10, top + TIP_LINE, heading, ' class="heading"')}${lines.join('')}</g>`;
}

/** One target for each label, as tall as the plot. It answers to the pointer, a tap and the keyboard without a script. */
function targets(chart: Chart, frame: Frame): string {
  return chart.labels
    .map((label, at) => {
      const middle = frame.center(at);
      const said = `${label}: ${chart.series.map(({ name, values }) => `${name} ${exact(values[at], chart.unit)}`).join(', ')}`;
      const slot = `<rect class="slot" x="${px(middle - frame.band / 2)}" y="${frame.top}" width="${px(frame.band)}" height="${px(frame.bottom - frame.top)}"/>`;
      return `<g class="hit" tabindex="0" role="img" aria-label="${escapeHtml(said)}">${slot}${tooltip(chart, frame, { label, at, middle })}</g>`;
    })
    .join('');
}

function captions({ type, labels, series, unit }: Chart, { band, center, y }: Frame): string {
  const [only] = series;
  if (series.length !== 1 || !only) return '';
  const last = only.values.findLastIndex((value) => value !== null);
  return only.values
    .flatMap((value, at) => {
      if (value === null || (type === 'bar' ? band < 44 || labels.length > 8 : at !== last)) return [];
      return [text(center(at), y(value) + (value < 0 ? 16 : -8), short(value, unit), ' class="caption only-1" text-anchor="middle"')];
    })
    .join('');
}

function labelNames(labels: readonly string[], { band, center }: Frame, line: number): string {
  const longest = Math.min(12, Math.max(...labels.map((label) => [...label].length)));
  const every = Math.ceil((longest * CHARACTER + 8) / band);
  const room = Math.max(3, Math.min(12, Math.floor((band * every) / CHARACTER)));
  return labels.flatMap((label, at) => (at % every === 0 ? [text(center(at), line, clipped(label, room), ' text-anchor="middle"')] : [])).join('');
}

function plot(chart: Chart, { name, width, height }: (typeof SIZES)[number]): string {
  const ticks = ticksFor(...rangeOf(chart));
  const [low = 0, high = 1] = [ticks[0], ticks.at(-1)];
  const names = tickLabels(ticks, chart.unit);
  const [left, right, top, bottom] = [Math.max(...names.map((label) => label.length)) * CHARACTER + 12, width - 8, 22, height - 26];
  const band = (right - left) / chart.labels.length;
  const frame: Frame = { width, left, right, top, bottom, band, center: (at) => left + band * (at + 0.5), y: (value) => bottom - ((value - low) / (high - low)) * (bottom - top) };
  const grid = ticks.map((tick, at) => {
    const line = `<path class="${tick === 0 ? 'axis' : 'grid'}" d="M${px(left)} ${px(frame.y(tick))}H${px(right)}"/>`;
    return line + text(left - 8, frame.y(tick) + 4, names[at] ?? '', ' text-anchor="end"');
  });
  const marks = (chart.type === 'bar' ? bars : lines)(chart, frame).map((drawn, slot) => `<g class="only-${slot + 1}">${drawn}</g>`);
  const content = [...grid, labelNames(chart.labels, frame, height - 8), ...marks, captions(chart, frame), targets(chart, frame)].join('');
  return `<svg class="plot ${name}" viewBox="0 0 ${width} ${height}" role="group" aria-label="${escapeHtml(chart.title)}">${content}</svg>`;
}

const table = ({ labels, series, unit }: Chart) =>
  `<details><summary>Show data</summary><div class="table"><table><thead><tr><th></th>${series.map(({ name }) => `<th class="number">${escapeHtml(name)}</th>`).join('')}</tr></thead><tbody>${labels
    .map((label, at) => `<tr><th>${escapeHtml(label)}</th>${series.map(({ values }) => `<td class="number">${escapeHtml(exact(values[at], unit))}</td>`).join('')}</tr>`)
    .join('')}</tbody></table></div></details>`;

const legend = (series: readonly Series[]) =>
  series.length < 2 ? '' : `<div class="legend" role="group" aria-label="Series">${series.map(({ name }, slot) => `<label><input type="checkbox" class="show-${slot + 1}" checked><i class="back-${slot + 1}"></i>${escapeHtml(name)}</label>`).join('')}</div>`;

/** The ring is one circle for each part, with `pathLength` 100, so a length is a percentage. */
function donut(chart: Chart): string {
  const values = chart.series[0]?.values.map((value) => value ?? 0) ?? [];
  const total = values.reduce((sum, value) => sum + value, 0);
  const shares = values.map((value) => (value / total) * 100);
  const gap = shares.filter((share) => share > 0).length > 1 ? 0.5 : 0;
  const starts = shares.map((_, at) => shares.slice(0, at).reduce((sum, share) => sum + share, 0));
  const center = (value: string, name: string, kind: string) => `<g class="${kind}">${text(100, 100, value, ' class="figure" text-anchor="middle"')}${text(100, 120, clipped(name, 18), ' text-anchor="middle"')}</g>`;
  const parts = shares.map((share, at) => {
    if (share === 0) return '';
    const label = chart.labels[at] ?? '';
    const percent = exact(share < 1 ? share : Math.round(share * 10) / 10, '%');
    return `<g class="part" tabindex="0" role="img" aria-label="${escapeHtml(`${label}: ${exact(values[at], chart.unit)}, ${percent}`)}"><circle class="ring stroke-${at + 1}" cx="100" cy="100" r="80" pathLength="100" stroke-dasharray="${px(Math.max(0.2, share - gap))} 100" stroke-dashoffset="${px(-(starts[at] ?? 0))}" transform="rotate(-90 100 100)"/>${center(percent, label, 'named')}</g>`;
  });
  const rows = chart.labels.map((label, at) => `<li><i class="back-${at + 1}"></i><span>${escapeHtml(label)}</span><b>${escapeHtml(exact(values[at], chart.unit))}</b></li>`);
  return `<div class="donut"><svg viewBox="0 0 200 200" role="group" aria-label="${escapeHtml(chart.title)}">${center(short(total, chart.unit), 'Total', 'total')}${parts.join('')}</svg><ul>${rows.join('')}</ul></div>`;
}

export function chartHtml(chart: Chart): string {
  const { title, unit, type, series } = chart;
  const caption = `<figcaption>${escapeHtml(title)}${unit === '' || isOnAxis(unit) ? '' : ` <small>${escapeHtml(unit)}</small>`}</figcaption>`;
  const drawing = type === 'donut' ? donut(chart) : legend(series) + SIZES.map((size) => plot(chart, size)).join('');
  return `<figure class="chart">${caption}${drawing}${table(chart)}</figure>\n`;
}

function sparkline(trend: readonly number[]): string {
  const [low, high] = [Math.min(...trend), Math.max(...trend)];
  const points = trend.map((value, at) => `${px((at / (trend.length - 1)) * 100)},${px(high === low ? 14 : 26 - ((value - low) / (high - low)) * 24)}`);
  return `<svg class="spark" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true"><polyline points="${points.join(' ')}"/></svg>`;
}

function change({ change: percent, changeLabel, better }: Kpi['items'][number]): string {
  if (percent === undefined) return changeLabel ? `<p class="change">${escapeHtml(changeLabel)}</p>` : '';
  const mood = percent === 0 ? 'same' : percent > 0 === (better === 'up') ? 'good' : 'bad';
  const [arrow, said] = percent === 0 ? ['→', 'No change'] : percent > 0 ? ['▲', 'Up'] : ['▼', 'Down'];
  return `<p class="change"><b class="${mood}"><span role="img" aria-label="${said}">${arrow}</span> ${escapeHtml(exact(Math.abs(percent), '%'))}</b>${changeLabel ? ` ${escapeHtml(changeLabel)}` : ''}</p>`;
}

export function kpiHtml({ title, items }: Kpi): string {
  const tiles = items.map((item) => {
    const value = typeof item.value === 'number' ? short(item.value, item.unit) : withUnit(item.value, item.unit);
    return `<div class="tile"><dt>${escapeHtml(item.label)}</dt><dd><strong>${escapeHtml(value)}</strong>${change(item)}${item.trend ? sparkline(item.trend) : ''}</dd></div>`;
  });
  return `<figure class="kpi">${title ? `<figcaption>${escapeHtml(title)}</figcaption>` : ''}<dl>${tiles.join('')}</dl></figure>\n`;
}
