import type { Chart, Kpi } from './blocks.js';

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (character) => ENTITIES[character] ?? character);

type Series = Chart['series'][number];
type Frame = { width: number; height: number; left: number; right: number; top: number; bottom: number };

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

const full = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const withUnit = (text: string, unit: string) => (unit === '' ? text : /^\p{Sc}$/u.test(unit) ? (text.startsWith('-') ? `-${unit}${text.slice(1)}` : unit + text) : unit === '%' ? `${text}%` : `${text} ${unit}`);
const exact = (value: number | null | undefined, unit: string) => (value == null ? 'no data' : withUnit(full.format(value), unit));
const short = (value: number, unit = '', largest = value) => withUnit((Math.abs(largest) >= 10_000 ? compact : full).format(value), unit);
/** A sign that every value already carries. */
const isSign = (unit: string) => unit === '%' || /^\p{Sc}$/u.test(unit);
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

function bars({ labels, series, stacked }: Chart, frame: Frame, y: (value: number) => number): string[] {
  const band = (frame.right - frame.left) / labels.length;
  const across = stacked ? 1 : series.length;
  const width = Math.max(1, Math.min(MAX_BAR, (band * 0.72 - GAP * (across - 1)) / across));
  const group = width * across + GAP * (across - 1);
  const base = labels.map(() => 0);
  return series.map(({ values }, slot) =>
    values
      .map((value, at) => {
        if (value === null) return '';
        const x = frame.left + band * at + (band - group) / 2 + (stacked ? 0 : slot * (width + GAP));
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

function lines({ type, labels, series }: Chart, frame: Frame, y: (value: number) => number): string[] {
  const band = (frame.right - frame.left) / labels.length;
  const x = (at: number) => frame.left + band * (at + 0.5);
  return series.map(({ values }, slot) => {
    const runs: { x: number; y: number }[][] = [[]];
    for (const [at, value] of values.entries()) {
      if (value === null) runs.push([]);
      else runs.at(-1)?.push({ x: x(at), y: y(value) });
    }
    const drawn = runs.filter((run) => run.length > 0);
    const path = (run: { x: number; y: number }[]) => run.map((point, at) => `${at === 0 ? 'M' : 'L'}${px(point.x)} ${px(point.y)}`).join('');
    const wash = type === 'area' ? drawn.map((run) => `<path class="wash fill-${slot + 1}" d="${path(run)}L${px(run.at(-1)?.x ?? 0)} ${px(y(0))}L${px(run[0]?.x ?? 0)} ${px(y(0))}Z"/>`).join('') : '';
    const alone = drawn.filter((run) => run.length === 1).flat();
    const dots = [...alone, ...(drawn.at(-1)?.slice(-1) ?? [])].map((point) => `<circle class="dot fill-${slot + 1}" cx="${px(point.x)}" cy="${px(point.y)}" r="4"/>`).join('');
    return `${wash}<path class="line stroke-${slot + 1}" d="${drawn.map(path).join('')}"/>${dots}`;
  });
}

/** One target for each label, as tall as the plot. It answers to the pointer, a tap and the keyboard without a script. */
function targets({ labels, series, unit }: Chart, frame: Frame): string {
  const band = (frame.right - frame.left) / labels.length;
  return labels
    .map((label, at) => {
      const rows = series.map(({ name, values }) => ({ name: clipped(name, 22), value: exact(values[at], unit) }));
      const middle = frame.left + band * (at + 0.5);
      const heading = clipped(label, 30);
      const width = Math.min(frame.width, Math.max(heading.length * TIP_CHARACTER, ...rows.map(({ name, value }) => (name.length + value.length + 2) * TIP_CHARACTER + 14)) + 20);
      const height = TIP_LINE * (rows.length + 1) + 12;
      const left = Math.max(0, Math.min(frame.width - width, middle > frame.width / 2 ? middle - width - 10 : middle + 10));
      const lines = rows.map(({ name, value }, slot) => {
        const line = frame.top + TIP_LINE * (slot + 2);
        return `<g class="only-${slot + 1}"><rect class="fill-${slot + 1}" x="${px(left + 10)}" y="${px(line - 8)}" width="8" height="8" rx="2"/>${text(left + 24, line, name)}${text(left + width - 10, line, value, ' class="value" text-anchor="end"')}</g>`;
      });
      return `<g class="hit" tabindex="0" role="img" aria-label="${escapeHtml(`${label}: ${series.map(({ name, values }) => `${name} ${exact(values[at], unit)}`).join(', ')}`)}"><rect class="slot" x="${px(frame.left + band * at)}" y="${frame.top}" width="${px(band)}" height="${px(frame.bottom - frame.top)}"/><g class="tip"><path class="cross" d="M${px(middle)} ${frame.top}V${px(frame.bottom)}"/><rect class="box" x="${px(left)}" y="${frame.top}" width="${px(width)}" height="${height}" rx="8"/>${text(left + 10, frame.top + TIP_LINE, heading, ' class="heading"')}${lines.join('')}</g></g>`;
    })
    .join('');
}

function captions({ type, labels, series, unit }: Chart, frame: Frame, y: (value: number) => number): string {
  const [only] = series;
  if (series.length !== 1 || !only) return '';
  const band = (frame.right - frame.left) / labels.length;
  const last = only.values.findLastIndex((value) => value !== null);
  return only.values
    .flatMap((value, at) => {
      if (value === null || (type === 'bar' ? band < 44 || labels.length > 8 : at !== last)) return [];
      return [text(frame.left + band * (at + 0.5), y(value) + (value < 0 ? 16 : -8), short(value, unit), ' class="caption only-1" text-anchor="middle"')];
    })
    .join('');
}

function plot(chart: Chart, { name, width, height }: (typeof SIZES)[number]): string {
  const ticks = ticksFor(...rangeOf(chart));
  const [low = 0, high = 1] = [ticks[0], ticks.at(-1)];
  const tickTexts = ticks.map((tick) => short(tick, isSign(chart.unit) ? chart.unit : '', Math.max(...ticks.map(Math.abs))));
  const frame: Frame = { width, height, left: Math.max(...tickTexts.map((tick) => tick.length)) * CHARACTER + 12, right: width - 8, top: 22, bottom: height - 26 };
  const y = (value: number) => frame.bottom - ((value - low) / (high - low)) * (frame.bottom - frame.top);
  const band = (frame.right - frame.left) / chart.labels.length;
  const longest = Math.min(12, Math.max(...chart.labels.map((label) => [...label].length)));
  const every = Math.ceil((longest * CHARACTER + 8) / band);
  const grid = ticks.map((tick, at) => `<path class="${tick === 0 ? 'axis' : 'grid'}" d="M${px(frame.left)} ${px(y(tick))}H${px(frame.right)}"/>${text(frame.left - 8, y(tick) + 4, tickTexts[at] ?? '', ' text-anchor="end"')}`).join('');
  const names = chart.labels.flatMap((label, at) => (at % every === 0 ? [text(frame.left + band * (at + 0.5), height - 8, clipped(label, Math.max(3, Math.min(12, Math.floor((band * every) / CHARACTER)))), ' text-anchor="middle"')] : [])).join('');
  const marks = (chart.type === 'bar' ? bars : lines)(chart, frame, y).map((drawn, slot) => `<g class="only-${slot + 1}">${drawn}</g>`).join('');
  return `<svg class="plot ${name}" viewBox="0 0 ${width} ${height}" role="group" aria-label="${escapeHtml(chart.title)}">${grid}${names}${marks}${captions(chart, frame, y)}${targets(chart, frame)}</svg>`;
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
    const percent = `${full.format(Math.round(share * 10) / 10)}%`;
    return `<g class="part" tabindex="0" role="img" aria-label="${escapeHtml(`${label}: ${exact(values[at], chart.unit)}, ${percent}`)}"><circle class="ring stroke-${at + 1}" cx="100" cy="100" r="80" pathLength="100" stroke-dasharray="${px(Math.max(0.2, share - gap))} 100" stroke-dashoffset="${px(-(starts[at] ?? 0))}" transform="rotate(-90 100 100)"/>${center(percent, label, 'named')}</g>`;
  });
  const rows = chart.labels.map((label, at) => `<li><i class="back-${at + 1}"></i><span>${escapeHtml(label)}</span><b>${escapeHtml(exact(values[at], chart.unit))}</b></li>`);
  return `<div class="donut"><svg viewBox="0 0 200 200" role="group" aria-label="${escapeHtml(chart.title)}">${center(short(total, chart.unit), 'Total', 'total')}${parts.join('')}</svg><ul>${rows.join('')}</ul></div>`;
}

export function chartHtml(chart: Chart): string {
  const { title, unit, type, series } = chart;
  const caption = `<figcaption>${escapeHtml(title)}${unit === '' || isSign(unit) ? '' : ` <small>${escapeHtml(unit)}</small>`}</figcaption>`;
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
  return `<p class="change"><b class="${mood}"><span role="img" aria-label="${said}">${arrow}</span> ${escapeHtml(full.format(Math.abs(percent)))}%</b>${changeLabel ? ` ${escapeHtml(changeLabel)}` : ''}</p>`;
}

export function kpiHtml({ title, items }: Kpi): string {
  const tiles = items.map((item) => {
    const value = typeof item.value === 'number' ? short(item.value, item.unit) : withUnit(item.value, item.unit);
    return `<div class="tile"><dt>${escapeHtml(item.label)}</dt><dd><strong>${escapeHtml(value)}</strong>${change(item)}${item.trend ? sparkline(item.trend) : ''}</dd></div>`;
  });
  return `<figure class="kpi">${title ? `<figcaption>${escapeHtml(title)}</figcaption>` : ''}<dl>${tiles.join('')}</dl></figure>\n`;
}
