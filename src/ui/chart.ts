import type { Bucket, Metric, Report } from "../messages.ts";
import { midnight, sum, tokensOf } from "../report.ts";
import { type Dashboard, action, aria, brand, button, esc, icon, series, tiny, dot, tip } from "./dom.ts";
import { bucketLabel, compact, costNote, costText, count, date, display, harnessName, hourSpan, pad, percent, requestCount, round, short, t, tr, unpriced, value, weekday } from "./text.ts";

function axis(n: number, metric: Metric) {
  if (!n) return "0";
  if (metric === "cost") return "$" + (n >= 1000 ? compact(n) : round(n, n < 1 ? 3 : 2));
  return metric === "tokens" || n > 9999 ? compact(n) : round(n);
}
function assistantLines(bucket: Bucket, metric: Metric): [string, string, string][] {
  return Object.entries(bucket.harnesses).map(([key, v]) => [
    harnessName(key),
    metric === "cost" ? costText(v) : metric === "requests" ? count(v.requests) : compact(v.tokens), series(key),
  ]);
}
function title(unit: Report["unit"], metric: Metric) {
  const cn = { hour: "每小时", day: "每日", week: "每周" };
  const en = { hour: "Hourly", day: "Daily", week: "Weekly" };
  return tr(cn[unit] + (metric === "tokens" ? "用量" : t(metric)), en[unit] + " " + t(metric).toLowerCase());
}

export function chart({ report, view, mobile }: Dashboard) {
  const { buckets, unit, totals, groups } = report;
  const { metric } = view;
  const n = buckets.length;
  const peak = buckets.reduce((a, b) => value(a, metric) >= value(b, metric) ? a : b);
  const max = value(peak, metric), avg = value(totals, metric) / n;
  const approx = (max || 1) * 1.06 / 4, exp = 10 ** Math.floor(Math.log10(approx));
  const step = Math.ceil(approx / exp * 2) * exp / 2;
  const height = 4 * (metric === "requests" ? Math.ceil(step) : step);
  const keys = groups.harness.rows.map(v => v.key).sort((a, b) => series(a).localeCompare(series(b)));
  const legends = keys.map(k => button("pick-harness", k, dot(series(k)) + `<span>${esc(harnessName(k))}</span>`,
    "legend", `data-series="${esc(k)}"`)).join("");
  const lines = Array.from({ length: 5 }, (_, i) =>
    `<div class="guide" style="bottom:${i * 25}%"><span>${axis(i * height / 4, metric)}</span></div>`).join("");
  const baseline = avg ? `<div class="baseline" style="bottom:${avg * 100 / height}%"></div>` : "";
  const freq = unit === "hour" ? (mobile ? 4 : 3) : n <= 7 ? 1 : Math.ceil(n / (mobile ? 5 : 7));
  const columns = buckets.map((b, i) => {
    const amount = value(b, metric);
    const stacks = keys.map(k => {
      const part = b.harnesses[k]?.[metric] ?? 0;
      return part ? `<i data-part="${esc(k)}" style="height:${part * 100 / height}%;background:${series(k)}"></i>` : "";
    }).join("");
    const label = bucketLabel(b, unit);
    const note = metric === "cost" && b.unpriced ? costNote(b)
      : unit === "hour" ? requestCount(b) + " · " + costText(b) : t(unit === "day" ? "hourView" : "dayView");
    const info = tip(label, [...assistantLines(b, metric), [t("total"), display(b, metric)]], note);
    const hour = new Date(b.at).getHours();
    const tick = i % freq ? "" : unit === "hour" ? tr(hour + "时", pad(hour) + ":00")
      : short(b.at) + (n <= 7 ? `<em>${weekday(b.at)}</em>` : "");
    const caption = b === peak && amount > 0 ?
      `<span class="bar-value" style="bottom:${amount * 100 / height}%">${esc(display(b, metric))}</span>` : "";
    const body = `<span class="stack" style="--w:${n <= 8 ? 48 : n <= 30 ? 24 : 12}px">${stacks}</span>${caption}<span class="xlabel">${tick}</span>`;
    const name = [label, display(b, metric), metric === "cost" && !unpriced(b) && costNote(b)].filter(Boolean).join(" ");
    return button("bucket", i, body, "bar column", `aria-label="${esc(name)}" ${info}`);
  }).join("");
  const when = unit === "hour" ? date(peak.at, { hour: "2-digit", minute: "2-digit" }) : short(peak.at);
  const unitLabel = t(unit === "week" ? "weekUnit" : unit);
  const avgLabel = t(unit === "hour" ? "hourly" : unit === "week" ? "weekly" : "daily");
  const range = mobile ? button("menu", "date", short(report.first) + (report.first === report.last ? "" : " – " + short(report.last)) + tiny("CaretDown"), "mobile-date") : "";
  return `<section class="card trend chart" aria-label="${title(unit, metric)}">
    <div class="card-top"><h2>${title(unit, metric)}</h2>${range}<div class="legends">${legends}</div></div>
    <div class="plot ${n > 8 ? "dense" : ""}">${lines}${baseline}<div class="columns">${columns}</div></div>
    <div class="trend-foot"><span>${icon("TrendUp")}${t("peak")} <b>${when}</b> · <b>${esc(display(peak, metric))}</b></span>
    <span class="avg-text"><i></i>${avgLabel} <b>${axis(avg, metric)}</b></span>
    <span class="with-usage">${buckets.filter(b => b.requests).length} / ${n} ${unitLabel}${tr("有用量", " active")}</span></div></section>`;
}

export function bucketDetail({ report, view }: Dashboard, index: number) {
  const b = report.buckets[index]!, { metric } = view;
  const rows = Object.keys(b.harnesses);
  const body = assistantLines(b, metric).map(([label, amount], i) =>
    `<div class="bucket-line">${brand(rows[i]!)}<span>${esc(label)}</span><b>${esc(amount)}</b></div>`).join("");
  return `<div class="bucket-head">
    ${action("period", index - 1, "CaretLeft", tr("上一时段", "Previous"), "", index ? "" : "disabled")}
    <h2>${bucketLabel(b, report.unit)}</h2>
    ${action("period", index + 1, "CaretRight", tr("下一时段", "Next"), "", index === report.buckets.length - 1 ? "disabled" : "")}</div>
    <div class="bucket-line bucket-sum">${t(metric)}<b>${esc(display(b, metric))}</b></div>
    ${body || t("empty")}<div class="pop-foot">${compact(tokensOf(b))} Token · ${requestCount(b)} · ${esc(costText(b))}${b.unpriced ? " · " + costNote(b) : ""}</div>
    ${report.unit === "hour" ? "" : button("drill", index, t(report.unit === "week" ? "dayView" : "hourView"), "cache-go")}`;
}

export function activity({ history, hours, first, last }: Report) {
  const high = Math.max(1, ...history.map(tokensOf));
  const offset = (new Date(history[0]!.at).getDay() + 6) % 7;
  const n = Math.ceil((history.length + offset) / 7);
  const labels: string[] = [];
  let streak = 0, best = 0, active = 0, prevMonth = -3;
  const cells = Array.from({ length: n }, (_, i) => {
    const column = Array.from({ length: 7 }, (_, j) => {
      const item = history[i * 7 + j - offset];
      if (!item) return "<i></i>";
      const { at, requests } = item;
      const tokens = tokensOf(item);
      if (requests) { active++; streak++; } else streak = 0;
      best = Math.max(best, streak);
      if (new Date(at).getDate() === 1 && i - prevMonth > 2 && i < n - 1) {
        labels.push(`<span style="left:${i * 100 / n}%">${date(at, { month: "short" })}</span>`);
        prevMonth = i;
      }
      const level = !tokens ? 0 : tokens < high * .19 ? 1 : tokens < high * .38 ? 2 : tokens < high * .66 ? 3 : 4;
      const label = date(at, { year: "numeric", month: "short", day: "numeric" });
      const info = tip(label + " " + weekday(at), [[t("tokens"), compact(tokens)], [t("requests"), count(requests)]]);
      return button("day", at, "", "h" + level + (first === last && at === first ? " focus-day" : ""),
        `tabindex="${at === history[364]!.at ? 0 : -1}" ${aria(label + " " + compact(tokens) + " Token")} ${info}`);
    }).join("");
    return `<div>${column}</div>`;
  }).join("");
  const most = hours.reduce((a, b, i) => tokensOf(b) > tokensOf(hours[a]!) ? i : a, 0);
  const max = tokensOf(hours[most]!);
  const histogram = hours.map((item, i) => {
    const h = max ? tokensOf(item) * 100 / max : 0;
    const info = tip(hourSpan(i), [[t("tokens"), compact(tokensOf(item))], [t("requests"), count(item.requests)], [t("cost"), costText(item)]]);
    return `<span class="hour-bar ${max && i === most ? "busy" : ""}" ${info}><i style="height:${h}%;--intensity:${Math.max(20, h)}%"></i>
      ${i % 4 ? "" : `<em>${tr(i + "时", pad(i))}</em>`}</span>`;
  }).join("");
  const days = [0, 1, 2, 3, 4, 5, 6].map(i => `<span>${i % 2 ? weekday(midnight(history[0]!.at, i - offset)) : ""}</span>`).join("");
  const scale = [0, 1, 2, 3, 4].map(i => `<i class="h${i}"></i>`).join("");
  const detail = [[tr("活跃", "Active"), active], [tr("连续", "Streak"), streak], [tr("最长连续", "Longest"), best]]
    .map(([label, v]) => `<span>${label} <b>${v} ${t("day")}</b></span>`).join("");
  return `<section class="card activity"><div class="card-top"><h2>${t("calendar")}</h2><span class="meta">${tr("近 12 个月", "Last year")} · Token</span>
    <span class="scale">${tr("少", "Less")}${scale}${tr("多", "More")}</span></div>
    <div class="hm-wrap"><div class="weekdays">${days}</div><div class="days"><div class="months">${labels.join("")}</div><div class="cells">${cells}</div></div></div>
    <div class="activity-foot">${detail}</div></section>
    <section class="card hours"><div class="card-top"><h2>${t("hours")}</h2><span class="meta">${t("month")} · Token</span></div>
    <div class="histogram">${histogram}</div><div class="activity-foot"><span>${tr("最活跃", "Most active")} <b>${max ? hourSpan(most) : "—"}</b></span>
    <span>${max ? tr("占 ", "") + esc(percent(max / tokensOf(sum(hours)))) : ""}</span></div></section>`;
}
