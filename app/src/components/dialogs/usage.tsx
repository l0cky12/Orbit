import { useEffect, useMemo, useRef, useState } from "react";
import { sampleUsage } from "../../core/sample-usage";
import { breakdown, providerName, summarizeGroups, usageWeek, type Grouping, type UsageCall, type UsageGroup, type Week } from "../../core/usage";
import { agentdCall } from "../../native/agentd-call";
import { isSimulated, selectClient, shell } from "../../native/bridge";
import { showsSample } from "../../ui/params";
import { useWorld } from "../../ui/session";
import { Icon } from "../Icon";
import { PickButton, Section, type Choice } from "./setting-rows";
import { WeeklyLimits } from "./usage-limits";
import "./usage.css";

const choices: Choice<Grouping>[] = [
  { value: "source", label: "By source" },
  { value: "bot", label: "By Bot" },
  { value: "routine", label: "By routine" },
  { value: "provider", label: "By provider" },
  { value: "model", label: "By model" },
];
const palette = ["blue", "amber", "teal", "purple", "pink", "green", "orange", "brown", "red", "grey"];
const sourceColors: Record<string, string> = { you: "blue", routine: "amber", bot: "teal", unknown: "grey" };
const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const count = (n: number) => n.toLocaleString() + (n === 1 ? " token" : " tokens");
const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
const share = (tokens: number, total: number) => tokens > 0 && tokens * 100 < total ? "<1%" : percent.format(tokens / total);

type Series = UsageGroup & { color: string };

function DailyChart({ week, daily, groups }: { week: Week; daily: number[]; groups: Series[] }) {
  const [day, setDay] = useState<number | null>(null);
  const peak = Math.max(...daily);
  const step = 10 ** Math.floor(Math.log10(peak / 3));
  const top = Math.max(1, Math.ceil(peak / 3 / step) * step) * 3;
  const heights = daily.slice(0, week.today + 1).map(() => 100);
  const points = () => heights.map((y, i) => `${i * 100 + 50},${y}`);
  const active = day === null ? [] : groups.filter((g) => g.daily[day]! > 0).sort((a, b) => b.daily[day]! - a.daily[day]!);

  return (
    <div className="usage-chart" role="group" aria-label="Daily tokens" onPointerLeave={(event) => { if (event.pointerType === "mouse" && !event.currentTarget.contains(document.activeElement)) setDay(null); }}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setDay(null); }}>
      <div className="usage-scale" aria-hidden="true">
        {[3, 2, 1, 0].map((tick) => <span key={tick}>{compact.format(top * tick / 3)}</span>)}
      </div>
      <div className="usage-plot">
        <svg viewBox="0 0 700 100" preserveAspectRatio="none" aria-hidden="true">
          {[0, 1, 2, 3].map((tick) => <line key={tick} x2="700" y1={tick * 100 / 3} y2={tick * 100 / 3} stroke="var(--hairline)" />)}
          {groups.map(({ key, color, daily }) => {
            const bottom = points().reverse();
            for (let i = 0; i < heights.length; i++) heights[i]! -= daily[i]! * 100 / top;
            const upper = points();
            if (week.today === 0) return <rect key={key} x="25" width="50" y={heights[0]} height={daily[0]! * 100 / top} fill={color} fillOpacity=".6" />;
            return (
              <g key={key}>
                <polygon points={[...upper, ...bottom].join(" ")} fill={color} fillOpacity=".32" />
                <polyline points={upper.join(" ")} fill="none" stroke={color} strokeWidth="1.5" />
              </g>
            );
          })}
        </svg>
        {week.days.map((dayDate, i) => (
          <button key={i} disabled={i > week.today} aria-label={weekday.format(dayDate) + " " + date.format(dayDate) + (i > week.today ? "" : ", " + count(daily[i]!))}
            aria-pressed={day === i} tabIndex={i === (day ?? 0) ? 0 : -1}
            onPointerEnter={() => setDay(i <= week.today ? i : null)}
            onFocus={() => setDay(i)} onClick={() => setDay(i)}
            onKeyDown={(event) => {
              const target = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: week.today }[event.key];
              if (target === undefined) return;
              event.preventDefault();
              event.currentTarget.parentElement?.querySelectorAll("button")[target]?.focus();
            }}>
            <span>{date.format(dayDate)}</span><span>{weekday.format(dayDate)}</span>
          </button>
        ))}
        {day !== null && (
          <div className="usage-readout" role="status" tabIndex={0}
            style={{ left: day * 100 / 6 + "%", transform: `translateX(-${day * 100 / 6}%)` }}>
            <b>{weekday.format(week.days[day])}, {date.format(week.days[day])} · {count(daily[day]!)}</b>
            {active.map(({ key, name, color, daily }) => (
              <div key={key}><i style={{ background: color }} /><bdi>{name}</bdi><span>{daily[day]!.toLocaleString()}</span></div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

const REFRESH_MS = 60_000;

type Snapshot = { calls: UsageCall[]; bots?: { id: string; name: string }[] };

function UsageCard({ calls, week, bots }: Snapshot & { week: Week }) {
  const roster = useWorld((world) => world.bots);
  const labels = bots ?? roster;
  const [by, setBy] = useState<Grouping>("source");
  const [filter, setFilter] = useState<string | null>();
  const [expanded, setExpanded] = useState(false);
  const heading = useRef<HTMLDivElement>(null);
  function select(group: Grouping) {
    setExpanded(false);
    setBy(group);
  }
  /** The button that changes the filter goes away with it, so the focus moves to the grouping. */
  function filterTo(provider: string | null | undefined, group = by) {
    select(group);
    setFilter(provider);
    heading.current?.querySelector("button")?.focus();
  }
  const { total, daily, groups, estimated, missing } = useMemo(
    () => breakdown(calls, week, new Map(labels.map(({ id, name }) => [id, name])), by, filter), [calls, week, labels, by, filter],
  );
  const visible = expanded ? groups : summarizeGroups(groups);
  const series = visible.map((g, i) => ({
    ...g, color: `var(--bot-${by === "source" ? sourceColors[g.key] : palette[i % palette.length]})`,
  }));
  return (
    <>
      <div className="usage-heading" ref={heading}>
        <div aria-live="polite">
          <strong>{count(total)}</strong>
          <p>{date.format(week.days[0])} – {date.format(week.days[6])} · Local time</p>
        </div>
        <PickButton label="Group by" name="usage" choices={choices} value={by} onPick={select} />
      </div>
      {filter !== undefined && (
        <button className="pill usage-filter" onClick={() => filterTo(undefined)} aria-label={"Clear provider filter: " + providerName(filter)}>
          <bdi>{providerName(filter)}</bdi><Icon name="close" size={13} />
        </button>
      )}
      <p className="usage-note">
        {isSimulated ? "Demo data" : "Chats, rooms and routines only. Screen questions, computer use and dictation cleanup aren’t counted."}
        {estimated && " Includes estimates."}
        {missing > 0 && ` ${missing.toLocaleString()} ${missing === 1 ? "call has" : "calls have"} no token count.`}
      </p>
      {total === 0 ? <p>{missing ? "No token counts available." : "No tokens recorded this week."}</p> : (
        <>
          <div className="usage-bar" aria-hidden="true">
            {series.map(({ key, tokens, color }) => <span key={key} style={{ width: tokens * 100 / total + "%", background: color }} />)}
          </div>
          <ul className="usage-legend" data-expanded={expanded} aria-label="Weekly breakdown">
            {series.map(({ key, name, provider, tokens, color }) => {
              const content = (
                <>
                  <i style={{ background: color }} />
                  <bdi>{name}</bdi>
                  <span>{tokens.toLocaleString()} <em>{share(tokens, total)}</em></span>
                </>
              );
              return (
                <li key={key}>
                  {by === "provider" && key !== "other" ? (
                    <button aria-label={`Show models for ${name}, ${count(tokens)}, ${share(tokens, total)}`}
                      onClick={() => filterTo(provider, "model")}>
                      {content}<Icon name="chevronRight" size={14} />
                    </button>
                  ) : <div>{content}</div>}
                </li>
              );
            })}
          </ul>
          {groups.length > 9 && (
            <button className="usage-expand" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? "Show fewer" : "Show all " + groups.length.toLocaleString()}
              <Icon name={expanded ? "chevronUp" : "chevronDown"} size={13} />
            </button>
          )}
          <DailyChart week={week} daily={daily} groups={series} />
        </>
      )}
    </>
  );
}

const loadUsage = selectClient<(week: Week) => Promise<Snapshot>>(
  ({ start, end }) => shell.weeklyUsage(start, end),
  () => async (week) => ({ calls: showsSample ? sampleUsage(week) : [] }),
  () => async ({ start, end }) => {
    const api = agentdCall("/v1");
    const [{ calls }, { agents }] = await Promise.all([
      api<Snapshot>("GET", "/usage?" + new URLSearchParams({ start, end })),
      api<{ agents: { id: string; name: string }[] }>("GET", "/agents"),
    ]);
    return { calls, bots: agents };
  },
);

export function Usage() {
  const [data, setData] = useState<(Snapshot & { week: Week }) | "error">();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let stale = false;
    const load = () => {
      if (document.hidden) return;
      const week = usageWeek(new Date());
      loadUsage(week).then(
        (snapshot) => { if (!stale) setData({ ...snapshot, week }); },
        () => { if (!stale) setData((shown) => shown ?? "error"); },
      );
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      stale = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [attempt]);
  return (
    <>
      <Section title="This week">
        <div className="usage">
          {!data ? <p>Loading usage…</p> : data === "error" ? (
            <p>Couldn’t load usage. <button className="pill" onClick={() => { setData(undefined); setAttempt(attempt + 1); }}>Try again</button></p>
          ) : <UsageCard {...data} />}
        </div>
      </Section>
      <WeeklyLimits />
    </>
  );
}
