import { DIMENSIONS, INTERVALS, ORIGINS, RANGES, type Dimension, type Report } from "../messages.ts";
import { midnight } from "../report.ts";
import { type Dashboard, type View, action, aria, button, chip, computer, entity, esc, icon, nameOf, option, pressed, tiny } from "./dom.ts";
import { costNote, count, date, day, originName, rangeLabel, refreshName, short, t, tr, weekday } from "./text.ts";
import type { Sources } from "./sources.ts";
import { fieldName, fields, type Sort } from "./breakdown.ts";

const presets = RANGES.filter(range => range !== "custom");
const allNames = { harness: "allHarnesses", model: "allModels", host: "allHosts", project: "allProjects" } as const;
const marks = { harness: "Robot", model: "Cube", host: "Devices", project: "Folder" };
export const filtered = (view: View) => DIMENSIONS.some(k => view.filters[k] !== undefined) || view.origin !== "all";

export function header(d: Dashboard, sources: Sources, canGoBack: boolean, scanning: boolean) {
  const { view, mobile, details } = d;
  const included = sources.list.filter(s => s.rows);
  const at = Math.min(...included.map(s => s.scan?.at || 0));
  const progress = included.length + "/" + sources.list.length;
  const summary = tr(`已汇总 ${progress} 台`, `Included ${progress} computers`);
  const updated = at && included.length ? date(at, { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
  const stamp = scanning ? t("scanning") + "…" : updated ? tr(updated + " 更新", "Updated " + updated) : "";
  const clock = `<span class="stamp">${stamp}</span>`;
  const interval = refreshName(view.interval);
  const refresh = action(scanning ? "cancel" : "refresh", "", scanning ? "X" : "ArrowsClockwise",
    scanning ? t("cancel") : t("refresh"), "manual", sources.list.some(s => s.host.channel !== undefined && s.host.status !== "offline") ? "" : "disabled");
  const control = `<div class="refresh-control">${refresh}${button("menu", "interval", `<span>${interval}</span>` + tiny("CaretDown"),
    "refresh-trigger", aria(t("interval") + " " + interval) + ' aria-haspopup="dialog"')}</div>`;
  const info = action("menu", "info", "Info", t("notes"), mobile ? "raised" : "");
  const back = action("back", "", mobile ? "CaretLeft" : "ArrowLeft", details ? t("overview") : t("back"),
    mobile ? "raised" + (canGoBack || details ? "" : " leave") : "");
  if (mobile) {
    const hosts = button("menu", "hosts", icon("Devices") + `<span>${progress}</span>`, "host-pill updated", aria(summary));
    return `<div class="phone-nav"><div class="nav-start">${back}${details ? "" : hosts}</div>
      <div class="phone-title"><h1>${details ? t("details") : t("usage")}</h1>${clock}</div>
      <div>${details ? refresh + info : control}</div></div>`;
  }
  return (canGoBack && !details ? back : "") + '<span class="flex"></span>' + chip("hosts", "Devices", summary, "updated") +
    clock + (details ? refresh : control) + info;
}

export function progress(sources: Sources, automatic: boolean) {
  return sources.list.map(({ host, scan, rows, failed, opening, since }) => {
    const label = computer(host);
    const issue = (reason: string) => `<div class="warning">${icon("WarningCircle")}${label}<span>${reason}</span></div>`;
    if (host.status === "offline" && rows && scan?.at) {
      const updated = date(scan.at, { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
      const limited = scan.since !== undefined && scan.since > (since ?? 0);
      return issue(tr("离线，数据更新于 " + updated, "Offline. Last updated " + updated) +
        (limited ? tr("，更早的记录尚未缓存", ". Earlier records are not cached.") : ""));
    }
    if (failed) return issue(t("failed") + (rows ? tr("，显示上次结果", ". Showing previous results.") : ""));
    if (scan?.running) {
      if ((automatic && rows) || (opening && scan.at)) return "";
      return `<div class="scanline">${label}<span>${t("scanning")}</span>
        <progress ${scan.total ? `value="${scan.done}" max="${scan.total}"` : ""}></progress>
        ${button("cancel", host.channel!, t("cancel"), "text-btn")}</div>`;
    }
    if (scan?.stopped || (rows?.length && !scan?.at)) return issue(t(scan?.at ? "kept" : "stopped"));
    if (scan?.failed) return issue(count(scan.failed) + tr(" 个文件没能读取", " unreadable files"));
    if (!rows && !sources.switching) return `<div class="warning">${label}<span>${t(host.status)}</span></div>`;
    return "";
  }).join("");
}
function selected(d: Dashboard, key: Dimension) {
  const value = d.view.filters[key];
  return value === undefined ? t(allNames[key]) : nameOf(d, key, value);
}
export function controls(d: Dashboard) {
  const { view, report, mobile } = d;
  const tags = DIMENSIONS.flatMap(field => {
    if (view.filters[field] === undefined) return [];
    const label = t(field) + " · " + selected(d, field);
    return [button("clear", field, icon(marks[field]) + `<span>${esc(label)}</span>` + tiny("X"), "filter-tag", aria(tr("取消筛选 ", "Remove ") + label))];
  });
  if (mobile && view.origin !== "all") tags.push(button("origin", "all", originName(view.origin) + tiny("X"), "filter-tag"));
  if (tags.length > 1) tags.push(button("clear", "all", t("clear"), "text-btn"));
  const hasExtra = !presets.slice(0, 3).some(k => view.range === k);
  const more = mobile ? button("menu", "range", (hasExtra ? view.range === "custom" ? tr("自选", "Custom") : t(view.range) : t("more")) +
    tiny("CaretDown"), "other-range", pressed(hasExtra)) : "";
  const ranges = presets.map((key, i) => button("range", key, t(key), mobile && i > 2 ? "tab-preset" : "", pressed(key === view.range))).join("");
  const scope = chip("harness", "FunnelSimple", selected(d, "harness"), view.filters.harness !== undefined ? "chosen" : "") +
    chip("origin", "Database", originName(view.origin), view.origin !== "all" ? "chosen" : "");
  const dateLabel = rangeLabel(report.first, report.last);
  const datePicker = mobile ? button("menu", "date", short(report.first) + " – " + short(report.last) + tiny("CaretDown"), "mobile-date")
    : chip("date", "CalendarBlank", dateLabel, "calendar-btn" + (view.range === "custom" ? " chosen" : ""));
  const extras = datePicker + '<span class="flex"></span>' + scope;
  return `<div class="settings-bar"><div class="toolbar">
    <div class="segment periods" role="group" aria-label="${t("date")}">${ranges}${more}</div>
    ${mobile ? `<div class="tablet-tools">${extras}</div>` : extras}
    ${action("menu", "filters", "SlidersHorizontal", t("filters"), "filter-button" + (mobile ? " raised" : "") + (filtered(view) ? " is-filtered" : ""))}
    </div>${tags.length ? `<div class="filter-row">${tags.join("")}</div>` : ""}</div>`;
}

export function footer({ report, prices }: Dashboard) {
  const at = prices?.at ? date(prices.at, { year: "numeric", month: "short", day: "numeric" }) : "—";
  const price = prices?.failed ? t("priceFailed") : tr("价格更新于 ", "Prices as of ") + at;
  return `<footer><div>${button("menu", "info", icon("Info") + t("notes"), "foot-action")}<span>${t("costNote")}</span>
    ${report.totals.unpriced ? `<span class="warn-text">${costNote(report.totals)}</span>` : ""}</div>
    <div><span>${price}</span>${button("price", "", t(prices?.updating ? "priceUpdating" : "priceUpdate"), "text-btn",
      (prices?.updating ? "disabled " : "") + `title="${t("priceSource")}"`)}</div></footer>`;
}

export function menuBody(name: string, d: Dashboard, sort: Sort, included: Set<string>) {
  const { view, report } = d;
  const note = (text: string) => `<div class="pop-foot">${text}</div>`;
  const next = (id: string, label: string, value = "") => option("menu", id, `<span>${label}</span>`, false, `<em>${esc(value)}</em>` + tiny("CaretRight"));
  switch (name) {
    case "interval":
      return `<h3>${t("interval")}</h3>` + INTERVALS.map(n => option("interval", n, refreshName(n), view.interval === n)).join("") +
        note(tr("仅在用量总览可见时自动刷新", "Only while the usage overview is visible"));
    case "range":
      return `<h3>${t("date")}</h3>` + presets.map(k => option("range", k, t(k), view.range === k)).join("") + next("date", t("custom"));
    case "filters":
      return `<h3>${t("filters")}</h3>` + DIMENSIONS.map(k => next(k, t(k), selected(d, k))).join("") +
        next("origin", t("origin"), originName(view.origin)) + next("date", t("date"), rangeLabel(report.first, report.last)) +
        (filtered(view) ? option("clear", "all", icon("ArrowCounterClockwise") + t("clear")) : "") + note(next("info", t("notes")));
    case "hosts":
      return `<h3>${tr("汇总电脑", "Computers")}</h3>` + d.hosts.map(h => d.mobile ?
        option("include", h.id, computer(h), included.has(h.id), h.status !== "ready" ? `<em>${t(h.status)}</em>` : "") :
        `<div class="option computer">${computer(h)}<span class="flex"></span>${h.status === "ready" ? icon("Check") : t(h.status)}</div>`).join("") +
        note(tr(d.mobile ? "仅汇总勾选的电脑，每次请求只统计一次。" : "在远程连接中勾选电脑，每次请求只统计一次。", "Usage from selected computers is deduplicated.")) +
        next("host", t("filters"));
    case "origin":
      return `<h3>${t("origin")}</h3>` + ORIGINS.map(key => option("origin", key, originName(key), view.origin === key)).join("") + note(t("sources"));
    case "info":
      return `<h3>${t("notes")}</h3><div class="explain"><p>${t("sources")}</p><p>${t("formula")}</p>
        <p>${t("costNote")}${tr("。", ". ")}${tr("订阅不按这个金额扣费，没有价格的请求仍计入 Token 和请求数。", "Subscription bills may differ. Unpriced requests still count toward tokens and requests.")}</p>
        <p>${t("priceSource")}</p></div>`;
    case "sort":
      return `<h3>${tr("排序", "Sort by")}</h3>` + fields.map(k => option("sort", k, fieldName(k), sort.key === k,
        sort.key === k ? tiny(sort.asc ? "ArrowUp" : "ArrowDown") : "")).join("");
  }
  const field = DIMENSIONS.find(k => k === name)!;
  const options = field === "host" ? d.hosts.map(h => h.id) : report.options[field];
  return `<h3>${t(field)}</h3>` + option("clear", field, t(allNames[field]), view.filters[field] === undefined) +
    options.map(key => option("pick-" + field, key, entity(d, field, key, true), view.filters[field] === key)).join("");
}

function monthOf(at: number, offset = 0) {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth() + offset, 1).getTime();
}
export class Calendar {
  month: number;
  start: number;
  end?: number;
  constructor(report: Report) {
    this.month = monthOf(report.last);
    this.start = report.first;
    this.end = report.last;
  }
  pick(at: number) {
    if (this.end !== undefined) {
      this.start = at;
      delete this.end;
    } else {
      this.end = Math.max(this.start, at);
      this.start = Math.min(this.start, at);
    }
  }
  step(n: number) { this.month = monthOf(this.month, n); }
  render(single: boolean) {
    const today = midnight(Date.now());
    const names = Array.from({ length: 7 }, (_, i) => `<span>${weekday(new Date(2026, 0, 5 + i).getTime())}</span>`).join("");
    const month = (at: number) => {
      const offset = (new Date(at).getDay() + 6) % 7;
      let days = "<span></span>".repeat(offset);
      for (let d = at, next = monthOf(at, 1); d < next; d = midnight(d, 1)) {
        const cls = d === this.start || d === this.end ? "edge" : d > this.start && this.end && d < this.end ? "selected" : "";
        days += button("pickDate", d, String(new Date(d).getDate()), cls + (d === today ? " current" : ""),
          aria(rangeLabel(d, d)) + (d > today ? " disabled" : ""));
      }
      return `<div class="month"><b>${date(at, { year: "numeric", month: "long" })}</b><div class="week">${names}</div><div class="dates">${days}</div></div>`;
    };
    const pick = this.end === undefined ? day(this.start) : rangeLabel(this.start, this.end);
    return `<div class="calendar"><div class="pre">${presets.map(k => option("range", k, t(k))).join("")}</div>
      <div class="months-wrap">${single ? "" : month(monthOf(this.month, -1))}${month(this.month)}
      ${action("month", -1, "CaretLeft", tr("上个月", "Previous month"), "prev")}
      ${action("month", 1, "CaretRight", tr("下个月", "Next month"), "next", this.month >= monthOf(today) ? "disabled" : "")}</div></div>
      <div class="cal-actions"><span>${pick}</span>${button("close", "", t("cancel"), "trigger")}${button("apply", "", t("apply"), "primary")}</div>`;
  }
}
