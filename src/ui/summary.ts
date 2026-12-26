import { METRICS, type Day, type Metric, type Report } from "../messages.ts";
import { hitRate, sum, tokensOf } from "../report.ts";
import { type Dashboard, action, aria, button, esc, icon, pressed, tiny, tip } from "./dom.ts";
import { compact, costNote, count, day, display, money, percent, rangeLabel, requestCount, round, short, t, tr, unpriced, value, weekday, zh } from "./text.ts";

type Point = { x: number; y: number };
function curve(points: Point[]) {
  const first = points[0]!;
  return `M${first.x} ${first.y}` + points.slice(1).map(({ x, y }, i) => {
    const prev = points[i]!;
    const dx = (x - prev.x) * .35;
    return `C${prev.x + dx} ${prev.y} ${x - dx} ${y} ${x} ${y}`;
  }).join("");
}

function gradient(id: string) {
  return `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".21"/>
    <stop offset="1" stop-color="currentColor" stop-opacity=".01"/></linearGradient></defs>`;
}

/** 没有输入的日期断开折线，真实的零命中率仍参与绘制。 */
function cachePlot(week: Day[], large = false, selected = 6) {
  const rates = week.map(hitRate);
  const valid = rates.filter(n => n !== undefined);
  const min = valid.length ? Math.min(...valid) : 0, max = valid.length ? Math.max(...valid) : 1;
  const span = Math.min(1, Math.max(.03, (max - min) * 1.36));
  const lo = Math.max(0, Math.min(1 - span, (min + max - span) / 2));
  const w = large ? 322 : 208, h = large ? 122 : 46, pad = large ? 24 : 6;
  const segments: Point[][] = [];
  const dots = rates.map((rate, i) => {
    const x = w * (i + .5) / 7;
    if (rate === undefined) return `<path d="M${x - 3} ${h / 2}h6" stroke="var(--sub)" stroke-width="1.5"/>`;
    const y = pad + (1 - (rate - lo) / span) * (h - 2 * pad);
    if (rates[i - 1] === undefined) segments.push([]);
    segments[segments.length - 1]!.push({ x, y });
    const on = i === selected;
    const label = large ? `<text x="${x}" y="${y - 13}" text-anchor="middle" font-size="10.5" font-weight="500"
      fill="${on ? "var(--blue)" : "var(--muted)"}">${esc(percent(rate))}</text>` : "";
    const halo = on ? `<circle cx="${x}" cy="${y}" r="${large ? 10 : 6.5}" fill="currentColor" opacity=".17"/>` : "";
    return `<g data-pt="${i}">${label}${halo}<circle class="week-dot" cx="${x}" cy="${y}" r="${large ? on ? 5 : 3.5 : on ? 3.5 : 2.6}"
      stroke="currentColor" stroke-width="1.6" fill="${on ? "currentColor" : large ? "var(--card)" : "var(--selected)"}"/></g>`;
  }).join("");
  const id = large ? "week-wide" : "week-small";
  const grid = large ? [.2, .5, .8].map(level => `<path d="M6 ${h * level}H${w - 6}" stroke="var(--line)" stroke-dasharray="3 4"/>`).join("") : "";
  const lines = segments.map(part => {
    const path = curve(part);
    return `<path d="${path} V${h} H${part[0]!.x} Z" fill="url(#${id})"/><path d="${path}" fill="none" stroke="currentColor"
      stroke-width="${large ? 2.6 : 2.2}" vector-effect="non-scaling-stroke" stroke-linecap="round"/>`;
  }).join("");
  return `<svg viewBox="0 0 ${w} ${h}" ${large ? "" : 'preserveAspectRatio="none"'} aria-hidden="true" class="week-svg" fill="none">
    ${gradient(id)}${grid}${lines}${dots}</svg>`;
}
const cacheFields = ["cacheRead", "cacheWrite", "input"] as const;
const dayLabel = (item: Day) => day(item.at) + " " + weekday(item.at);
const abbr = (item: Day) => zh() ? weekday(item.at).slice(-1) : weekday(item.at).slice(0, 1);
function cacheTrend(week: Day[]) {
  const rates = week.map(hitRate).filter(n => n !== undefined);
  const range = rates.length ? [...new Set([percent(Math.min(...rates)), percent(Math.max(...rates))])].join(" – ") : t("noData");
  const days = week.map((item, i) => {
    const hit = hitRate(item);
    const info = hit === undefined ? tip(dayLabel(item), [], t("noInput")) :
      tip(dayLabel(item), [[t("rate"), percent(hit)], ...cacheFields.map((k): [string, string] => [t(k), compact(item[k])])]);
    return button("cache", i, `<span>${abbr(item)}</span>`, "week-hit", aria(dayLabel(item) + " " + percent(hit)) + " " + info);
  }).join("");
  return `<div class="cache-trend"><div class="week-cap"><span>${t("week")}</span><span>${esc(range)}</span></div>
    <div class="week-graph">${cachePlot(week)}<div class="week-hits">${days}</div></div></div>`;
}

export function cacheDetail(report: Report, index: number) {
  const week = report.history.slice(-7), item = week[index]!;
  const current = hitRate(item), prev = hitRate(report.history[report.history.length - 8 + index]!);
  const diff = current === undefined || prev === undefined ? undefined : (current - prev) * 100;
  const change = current === undefined ? t("noInput") : diff === undefined ? tr("前一天没有数据", "No data the previous day")
    : Math.abs(diff) < .05 ? tr("与前一天持平", "Unchanged from the previous day")
    : tr(`比前一天${diff > 0 ? "上升" : "下降"} ${round(Math.abs(diff))} 个百分点`,
      `${diff > 0 ? "+" : "−"}${round(Math.abs(diff))} pp vs. the previous day`);
  const stats = cacheFields.map(k => `<div><span>${t(k)}</span><strong>${current === undefined ? "—" : compact(item[k])}</strong></div>`).join("");
  const options = week.map((d, i) => button("cache", i, `${new Date(d.at).getDate()}<span>${weekday(d.at)}</span>`, "pick-day",
    pressed(index === i) + " " + aria(dayLabel(d) + " " + percent(hitRate(d))))).join("");
  return `<div class="week-heading"><div><h2>${t("rate")}</h2><span>${t("week")} · ${short(week[0]!.at)} – ${short(week[6]!.at)}</span></div>
    ${action("close", "", "X", t("close"))}</div>
    <div class="week-readout"><div><span>${dayLabel(item)}</span><strong>${esc(percent(current))}</strong></div>
    <div class="readout-aside"><span>${tr("近 7 天整体", "7-day total")}</span><b>${esc(percent(hitRate(sum(week))))}</b></div></div>
    <div class="expanded-week">${cachePlot(week, true, index)}<div class="choose-day">${options}</div></div>
    <div class="week-change">${change}</div><div class="cache-stats">${stats}</div>
    <p class="formula">${t("formula")}</p>
    ${button("day", item.at, tr(`查看 ${day(item.at)}用量`, `View ${day(item.at)} usage`) + tiny("CaretRight"), "cache-go", item.requests ? "" : "disabled")}`;
}

function sparkBars(month: Day[], mobile: boolean) {
  const max = Math.max(1, ...month.map(tokensOf));
  const bars = month.map(item => {
    const ratio = tokensOf(item) / max;
    const style = `style="height:${Math.max(3, ratio * 100)}%;--fade:${.38 + .48 * ratio}"`;
    if (mobile) return `<i ${style}></i>`;
    return button("day", item.at, "", "", style + " " + aria(dayLabel(item) + " " + compact(tokensOf(item)) + " Token") +
      " " + tip(dayLabel(item), [[t("tokens"), count(tokensOf(item))], [t("requests"), count(item.requests)]]));
  }).join("");
  return `<span class="tiny-bars ${mobile ? "m-bars" : "hero-spark"}">${bars}</span>`;
}

export function summary({ report, mobile }: Dashboard) {
  const { totals, history, previous, query, first, last } = report;
  const month = history.slice(-30), week = history.slice(-7);
  const today = compact(tokensOf(month[29]!)), monthly = compact(tokensOf(sum(month)));
  const bars = sparkBars(month, mobile);
  if (mobile) {
    const labels = week.map(d => `<span data-abbr="${abbr(d)}">${weekday(d.at)}</span>`).join("");
    const cache = sum(week);
    const left = `<div class="m-label">${icon("ChartLineUp")}${tr("今日 Token", "Tokens today")}</div><strong>${today}</strong>
      <span class="m-sub">${t("month")} · ${monthly}</span>${bars}`;
    const right = `<div class="m-label">${icon("Database")}${t("rate")}${tiny("CaretRight")}</div><strong>${esc(percent(hitRate(cache)))}</strong>
      <span class="m-sub">${t("week")} · ${tr("命中 ", "")}${compact(cache.cacheRead)}</span>
      <div class="m-week">${cachePlot(week)}<div class="tablet-labels">${labels}</div></div>`;
    return `<section class="card phone-hero">${button("range", "30d", left, "today-total") + button("cache", 6, right, "phone-cache")}</section>`;
  }
  const hit = hitRate(totals), before = hitRate(previous);
  const scope = query.range === "custom" ? rangeLabel(first, last) : t(query.range);
  const compare = hit !== undefined && before !== undefined ?
    `<small class="cache-compare">${icon(hit >= before ? "TrendUp" : "TrendDown")} ${round(Math.abs(hit - before) * 100)}${tr(" 个百分点", " pp")}</small>` : "";
  const info = tip(t("rate") + " · " + scope, cacheFields.map(k => [t(k), compact(totals[k])]), t("formula"));
  return `<section class="card summary" aria-label="${t("usage")}">
    <div class="stats-head"><div class="head-text"><h2 class="selector-title">${icon("ChartLineUp")}${t("usage")}</h2>
      <div class="hero-value">${today}<small>${tr("今日 Token", "Tokens today")}</small></div>
      <div class="note">${t("month")} · ${monthly} Token</div></div>${bars}</div>
    <div class="cache-head"><div class="head-text" role="button" tabindex="0" data-act="cache" data-value="6" ${info}>
      <h2 class="selector-title">${icon("Database")}${t("rate")}<span class="scope-note">${query.range === "7d" ? "" : scope}</span></h2>
      <div class="hero-value">${esc(percent(hit))}${compare}</div>
      <div class="note">${tr("命中 ", "Read ")}${compact(totals.cacheRead)}<span> · ${tr("写入 ", "Write ")}${compact(totals.cacheWrite)}</span></div>
    </div>${cacheTrend(week)}</div></section>`;
}

function spark(report: Report, metric: Metric) {
  const n = Math.min(26, report.buckets.length);
  if (n < 2 || metric === "cost" && unpriced(report.totals)) return "";
  const size = report.buckets.length / n;
  const samples = Array.from({ length: n }, (_, i) => value(sum(report.buckets.slice(Math.floor(i * size), Math.floor((i + 1) * size))), metric));
  const max = Math.max(...samples), min = Math.min(...samples);
  const points = samples.map((v, i) => ({ x: 2 + i * 78 / (n - 1), y: 29 - (v - min) / (max - min || 1) * 23 }));
  const d = curve(points);
  return `<svg class="spark" viewBox="0 0 84 36" aria-hidden="true">${gradient("ink-" + metric)}
    <path d="${d}L80 36H2Z" fill="url(#ink-${metric})"/><path d="${d}" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" fill="none"/>
    <circle cx="80" cy="${points[n - 1]!.y}" r="2.45" fill="currentColor"/></svg>`;
}

export function metrics({ report, view, mobile }: Dashboard) {
  const { totals, previous, days, buckets, first, last } = report;
  const hours = buckets.filter(b => b.requests).length;
  const notes = {
    tokens: days === 1 ? tr(hours + " 个小时有用量", hours + " active hours") : t("daily") + " " + compact(tokensOf(totals) / days),
    cost: totals.unpriced ? unpriced(totals) ? t("noPrice") : tr(count(totals.unpriced) + " 次未计价", count(totals.unpriced) + " unpriced") :
      tr("每次约 ", "Avg. ") + money(totals.cost / totals.requests),
    requests: mobile ? compact(tokensOf(totals) / totals.requests) + tr(" Token/次", " tok/req") :
      tr("每次 ", "Avg. ") + compact(tokensOf(totals) / totals.requests) + " Token",
  };
  const icons = { tokens: "Stack", cost: "Coins", requests: "ArrowUpRight" };
  const cards = METRICS.map(field => {
    const amount = display(totals, field), base = value(previous, field);
    const delta = base && (value(totals, field) / base - 1) * 100;
    const compare = base && (field !== "cost" || !totals.unpriced && !previous.unpriced) ?
      `<span class="compare"><span class="prior">${tr(`比前 ${days} 天`, `vs. ${days}d`)}</span>
      ${icon(delta >= 0 ? "TrendUp" : "TrendDown")}${round(Math.abs(delta))}%</span>` : "";
    const info = tip(t(field), [[rangeLabel(first, last), field === "tokens" ? count(tokensOf(totals)) : amount],
      [tr("上一周期", "Previous period"), previous.requests ? display(previous, field) : "—"]], field === "cost" ? costNote(totals) || t("costNote") : "");
    const body = `<div class="metric-label">${icon(icons[field])}${t(field)}<div class="flex"></div>${compare}</div>
      <div class="metric-val${amount.length > 7 ? " long" : ""}">${esc(amount)}</div>
      <div class="note${field === "cost" && totals.unpriced ? " warn-text" : ""}">${esc(notes[field])}</div>${spark(report, field)}`;
    return button("metric", field, body, "card metric " + field, `aria-label="${t(field)}" title="${esc(field === "requests" ? requestCount(totals) : amount)}" ${pressed(field === view.metric)} ${info}`);
  }).join("");
  return `<div class="metrics stats" role="group" aria-label="${t("metric")}">${cards}</div>`;
}
