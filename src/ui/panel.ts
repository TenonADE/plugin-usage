// 页面入口：筛选、合计、趋势图和三种分组。
import type {} from "@tenonade/protocol/panel";
import { ORIGINS, RANGES, type Group, type Query, type Report, type ToPage, type Totals, type ToProcess } from "../messages.ts";
import { chart, swatch, type Metric } from "./chart.ts";
import { h, icon } from "./dom.ts";
import { compact, count, date, harnessName, money, originName, percent, rangeName, t } from "./text.ts";

type Scan = Extract<ToPage, { type: "scan" }>;
type Prices = Extract<ToPage, { type: "prices" }>;
type Dimension = keyof Report["groups"];
interface Saved extends Query { metric: Metric; dimension: Dimension }

const DIMENSIONS = ["harness", "model", "project"] as const;
const panel = window.tenonPanel;
const send = (message: ToProcess) => void panel.send(message as object as Record<string, never>).catch(() => {});

let view: Saved = { range: "7d", origin: "all", metric: "tokens", dimension: "harness" };
let report: Report | undefined;
let scan: Scan | undefined;
let prices: Prices | undefined;

const head = h("header");
const progress = h("div", { class: "progress-area", role: "status" });
const content = h("div", { class: "content" });
document.body.append(h("main", {}, head, progress, content));

function choices<T extends string>(label: string, options: readonly T[], selected: T, name: (option: T) => string, pick: (option: T) => void) {
  return h("div", { class: "choices", role: "group", "aria-label": label }, ...options.map(option => {
    const button = h("button", { type: "button", "aria-pressed": String(option === selected) }, name(option));
    button.addEventListener("click", () => pick(option));
    return button;
  }));
}

function change(next: Partial<Saved>) {
  view = { ...view, ...next };
  panel.update({ state: { ...view } });
  if (next.range || next.origin) query();
  render();
}
const query = () => send({ type: "query", query: { range: view.range, origin: view.origin } });

function costText({ cost, unpriced, requests }: Totals) {
  return requests && unpriced === requests ? t("noPrice") : money(cost);
}

function stat(label: string, value: string, note = "", title = "") {
  return h("div", { class: "stat", title }, h("div", { class: "stat-label" }, label), h("div", { class: "stat-value" }, value), note && h("div", { class: "stat-note" }, note));
}

function stats(totals: Totals) {
  const { requests, input, cacheRead, cacheWrite, output, unpriced } = totals;
  const sent = input + cacheRead + cacheWrite;
  return h("div", { class: "stats" },
    stat(t("estimate"), costText(totals), unpriced && unpriced < requests ? `${count(unpriced)} ${t("partial")}` : ""),
    stat(t("total"), compact(sent + output), count(requests) + t("requestCount"), count(sent + output)),
    stat(t("input"), compact(input), cacheWrite ? `${t("cacheWrite")} ${compact(cacheWrite)}` : "", count(input)),
    stat(t("cacheRead"), compact(cacheRead), sent ? t("hitRate") + percent(cacheRead / sent) : "", count(cacheRead)),
    stat(t("output"), compact(output), "", count(output)));
}

function groupName(dimension: Dimension, key: string) {
  if (dimension === "harness") return h("span", { class: "group-name" }, swatch(key), harnessName(key));
  if (dimension === "model") return h("span", { class: "group-name" }, key || t("unknownModel"));
  const name = key.split("/").findLast(Boolean);
  return h("span", { class: "group-name", title: key }, h("span", { class: "project" }, name ?? t("noProject")),
    !!key && h("span", { class: "path" }, key));
}

function table({ groups }: Report, dimension: Dimension) {
  const { rows, rest } = groups[dimension];
  const number = (value: number) => h("td", { title: count(value) }, compact(value));
  const row = (group: Group) => h("tr", {}, h("th", { scope: "row" }, groupName(dimension, group.key)), h("td", {}, count(group.requests)),
    number(group.input), number(group.cacheRead), number(group.cacheWrite), number(group.output),
    h("td", { class: group.unpriced === group.requests ? "muted" : "", title: group.unpriced ? `${count(group.unpriced)} ${t("partial")}` : "" }, costText(group)));
  return h("div", { class: "table" }, h("table", {},
    h("thead", {}, h("tr", {}, ...[t(dimension), t("requests"), t("input"), t("cacheRead"), t("cacheWrite"), t("output"), t("cost")].map(name => h("th", { scope: "col" }, name)))),
    h("tbody", {}, ...rows.map(row))), rest > 0 && h("p", { class: "muted" }, t("rest") + count(rest) + t("restItems")));
}

function renderProgress() {
  if (!scan?.running) {
    const notes = [!scan?.at && scan && t("cancelled"), scan?.failed && `${count(scan.failed)} ${t("failedFiles")}`].filter(note => typeof note === "string");
    return progress.replaceChildren(...notes.map(note => h("p", { class: "warning" }, note)));
  }
  const { done, total } = scan;
  const cancel = h("button", { class: "text-button", type: "button" }, t("cancel"));
  cancel.addEventListener("click", () => send({ type: "cancel" }));
  progress.replaceChildren(h("div", { class: "progress" },
    h("span", {}, total ? `${t("scanning")} ${count(done)} / ${count(total)}` : t("scanningTenon")),
    h("progress", { max: String(total || 1), value: total ? String(done) : undefined }), cancel));
}

function renderHead() {
  const refresh = h("button", { class: "button", type: "button", title: t("refresh"), "aria-label": t("refresh"), disabled: scan?.running ? "" : undefined }, icon("refresh"));
  refresh.addEventListener("click", () => send({ type: "scan" }));
  // 页面名称由桌面端显示在上方。
  head.replaceChildren(h("div", { class: "filters" }, choices(t("range"), RANGES, view.range, rangeName, range => change({ range })),
    choices(t("origin"), ORIGINS, view.origin, originName, origin => change({ origin }))),
  h("span", { class: "updated" }, scan?.at ? t("updated") + date(scan.at, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : ""), refresh);
}

function priceLine() {
  const update = h("button", { class: "text-button", type: "button", title: t("priceSource"), disabled: prices?.updating ? "" : undefined }, prices?.updating ? t("priceUpdating") : t("priceUpdate"));
  update.addEventListener("click", () => send({ type: "updatePrices" }));
  const state = prices?.failed ? t("priceFailed") : prices?.at ? t("priceAt") + date(prices.at, { year: "numeric", month: "short", day: "numeric" }) : t("priceNone");
  return h("div", { class: "notes" }, h("p", {}, h("span", { class: prices?.failed ? "warning" : "" }, state), update, h("span", {}, t("priceSource"))),
    h("p", {}, t("costNote")), h("p", {}, t("sources")));
}

function render() {
  renderHead();
  renderProgress();
  if (!report) return content.replaceChildren();
  if (!report.totals.requests) {
    // 首次扫描还没有结果时，进度条已经说明了状态。
    if (scan?.running) return content.replaceChildren();
    return content.replaceChildren(h("p", { class: "empty" }, view.range === "all" && view.origin === "all" ? t("emptyFirst") : t("empty")));
  }
  const trend = { hour: "trendHour", day: "trendDay", week: "trendWeek" } as const;
  content.replaceChildren(stats(report.totals),
    h("section", {}, h("div", { class: "section-head" }, h("h2", {}, t(trend[report.unit])),
      choices(t("metric"), ["tokens", "cost"] as const, view.metric, t, metric => change({ metric }))), chart(report, view.metric)),
    h("section", {}, choices("", DIMENSIONS, view.dimension, t, dimension => change({ dimension })), table(report, view.dimension)),
    priceLine());
}

panel.onMessage(payload => {
  const message = payload as object as ToPage;
  if (message.type === "report") {
    // 快速切换时丢掉上一个范围的结果。
    if (message.report.query.range !== view.range || message.report.query.origin !== view.origin) return;
    ({ report } = message);
  } else if (message.type === "scan") {
    scan = message;
    renderHead();
    return renderProgress();
  } else prices = message;
  render();
});
panel.onEnvironment(render);

render();
const { state } = await panel.ready;
view = { ...view, ...state as Partial<Saved> | undefined };
query();
render();
