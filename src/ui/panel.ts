// 页面入口：筛选、合计、趋势图和按电脑等分组。
import type { PanelHost } from "@tenonade/protocol/panel";
import { merge, MATCH_MS } from "../merge.ts";
import { pricer } from "../prices.ts";
import { since, summarize } from "../report.ts";
import { Sources } from "./sources.ts";
import { ORIGINS, RANGES, type Group, type Query, type Report, type ToPage, type Totals, type ToProcess } from "../messages.ts";
import { chart, swatch, type Metric } from "./chart.ts";
import { h, icon } from "./dom.ts";
import { compact, costNote, costText, count, date, harnessName, originName, percent, rangeName, scopeText, t } from "./text.ts";

type Scan = Extract<ToPage, { type: "scan" }>;
type Prices = Extract<ToPage, { type: "prices" }>;
type Dimension = keyof Report["groups"];
interface Saved extends Query { metric: Metric; dimension: Dimension }

const DIMENSIONS = ["harness", "model", "project", "host"] as const;
const panel = window.tenonPanel;
const send = (message: ToProcess, channel?: number) => panel.send(message, channel);
const sources = new Sources(send, calculate);

let view: Saved = { range: "7d", origin: "all", metric: "tokens", dimension: "harness" };
let report: Report | undefined;
let now = Date.now();
let displayedAt = now;
const start = () => Math.max(0, since(view, now) - MATCH_MS);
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
  if (next.range) query(false);
  else if (next.origin) calculate();
  else render();
}

function query(refresh: boolean) {
  now = Date.now();
  for (const source of sources.list) sources.query(source, start(), refresh);
  renderHead();
  renderProgress();
}

function calculate() {
  const snapshots = sources.snapshots();
  const query = sources.switching && report ? { ...view, range: report.query.range } : view;
  if (!sources.switching) displayedAt = now;
  report = prices && snapshots.size ? summarize(query, merge(snapshots, since(query, displayedAt)), pricer(prices.prices), displayedAt) : undefined;
  render();
}

function computer({ name, icon, localMark }: PanelHost) {
  return h("span", { class: "group-name computer", title: name },
    h("img", { src: icon, alt: "" }), h("span", { class: "group-label" }, name),
    localMark && h("img", { class: "local-mark", src: localMark.icon, alt: localMark.label, title: localMark.label }));
}

function stat(label: string, value: string, note = "", title = "") {
  return h("div", { class: "stat", title }, h("div", { class: "stat-label" }, label), h("div", { class: "stat-value" }, value), note && h("div", { class: "stat-note" }, note));
}

function stats(totals: Totals) {
  const { requests, input, cacheRead, cacheWrite, output } = totals;
  const sent = input + cacheRead + cacheWrite;
  return h("div", { class: "card stats" },
    stat(t("estimate"), costText(totals), costNote(totals)),
    stat(t("total"), compact(sent + output), count(requests) + t("requestCount"), count(sent + output)),
    stat(t("input"), compact(input), cacheWrite ? `${t("cacheWrite")} ${compact(cacheWrite)}` : "", count(input)),
    stat(t("cacheRead"), compact(cacheRead), sent ? t("hitRate") + percent(cacheRead / sent) : "", count(cacheRead)),
    stat(t("output"), compact(output), "", count(output)));
}

function groupName(dimension: Dimension, key: string) {
  if (dimension === "harness") return h("span", { class: "group-name" }, swatch(key), h("span", { class: "group-label" }, harnessName(key)));
  if (dimension === "model") return h("span", { class: "group-name", title: key }, h("span", { class: "group-label" }, key || t("unknownModel")));
  if (dimension === "host") return computer(sources.list.find(({ host }) => host.id === key)!.host);
  const name = key.split("/").findLast(Boolean);
  return h("span", { class: "group-name", title: key }, h("span", { class: "group-label" }, name ?? t("noProject")),
    !!key && h("span", { class: "path" }, key));
}

function table({ groups }: Report, dimension: Dimension) {
  const { rows, rest } = groups[dimension];
  const number = (value: number) => h("td", { title: count(value) }, compact(value));
  const row = (group: Group) => h("tr", {}, h("th", { scope: "row" }, groupName(dimension, group.key)), h("td", {}, count(group.requests)),
    number(group.input), number(group.cacheRead), number(group.cacheWrite), number(group.output),
    h("td", { class: group.unpriced === group.requests ? "muted" : "", title: costNote(group) }, costText(group)));
  return h("div", { class: "card table" }, h("div", { class: "table-scroll", tabindex: "0", role: "region", "aria-label": t(dimension) }, h("table", {},
    h("thead", {}, h("tr", {}, ...[t(dimension), t("requests"), t("input"), t("cacheRead"), t("cacheWrite"), t("output"), t("cost")].map(name => h("th", { scope: "col" }, name)))),
    h("tbody", {}, ...rows.map(row)))), rest > 0 && h("p", { class: "muted" }, t("rest") + count(rest) + t("restItems")));
}

function renderProgress() {
  progress.replaceChildren();
  const switching = sources.switching && report;
  content.setAttribute("aria-busy", String(!!switching));
  if (switching) {
    progress.append(h("p", { class: "reading" }, t("readingRange")
      .replace("{next}", rangeName(view.range)).replace("{previous}", rangeName(switching.query.range))));
  }
  for (const { host, scan, rows, failed } of sources.list) {
    if (!rows && !scan?.running || failed) {
      progress.append(h("div", { class: "progress" }, computer(host), h("span", {}, t(failed ? "failed" : host.status))));
    }
    if (scan) scanProgress(host, scan);
  }
}

function scanProgress(host: PanelHost, scan: Scan) {
  if (!scan.running) {
    const notes = [scan.stopped && !scan.at && t("cancelled"), scan.at && scan.stopped && t("kept"), scan.failed && `${count(scan.failed)} ${t("failedFiles")}`].filter(note => typeof note === "string");
    return progress.append(...notes.map(note => h("p", { class: "progress warning" }, computer(host), h("span", {}, note))));
  }
  const { done, total } = scan;
  const cancel = h("button", { class: "text-button", type: "button" }, t("cancel"));
  cancel.addEventListener("click", () => void send({ type: "cancel" }, host.channel).catch(() => {}));
  progress.append(h("div", { class: "progress" }, computer(host),
    h("span", {}, total ? `${t("scanning")} ${count(done)} / ${count(total)}` : t("scanningTenon")),
    h("progress", { max: String(total || 1), value: total ? String(done) : undefined }), cancel));
}

function renderHead() {
  const loaded = sources.list.filter(s => s.rows && !sources.switching);
  const at = Math.min(...loaded.map(s => s.scan?.at ?? 0));
  const refresh = h("button", { class: "button", type: "button", title: t("refresh"), "aria-label": t("refresh"), disabled: sources.list.every(s => s.scan?.running || !s.host.channel) ? "" : undefined }, icon("refresh"));
  refresh.addEventListener("click", () => query(true));
  // 页面名称由桌面端显示在上方。
  head.replaceChildren(h("div", { class: "filters" }, choices(t("range"), RANGES, view.range, rangeName, range => change({ range })),
    choices(t("origin"), ORIGINS, view.origin, originName, origin => change({ origin }))),
  h("div", { class: "update" }, h("span", { class: "updated" }, t("summary") + loaded.length + "/" + sources.list.length + t("computers"),
    !!loaded.length && !!at && " · " + t("updated") + date(at, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })), refresh));
}

function priceLine() {
  const update = h("button", { class: "text-button", type: "button", title: t("priceSource"), disabled: prices?.updating ? "" : undefined }, prices?.updating ? t("priceUpdating") : t("priceUpdate"));
  update.addEventListener("click", () => void send({ type: "updatePrices" }).catch(() => {}));
  const state = prices?.failed ? t("priceFailed") : prices?.at ? t("priceAt") + date(prices.at, { year: "numeric", month: "short", day: "numeric" }) : t("priceNone");
  return h("div", { class: "notes" }, h("p", {}, h("span", { class: prices?.failed ? "warning" : "" }, state), update, h("span", {}, t("priceSource"))),
    h("p", {}, t("costNote")), h("p", {}, t("sources")));
}

function section(title: string, card: HTMLElement, action?: HTMLElement, description?: string) {
  return h("section", { "aria-label": title },
    h("div", { class: "section-head" }, h("h2", {}, title), action),
    description && h("p", { class: "scope" }, description), card);
}

function render() {
  renderHead();
  renderProgress();
  if (!report) return content.replaceChildren();
  if (!report.totals.requests) {
    return content.replaceChildren(h("p", { class: "card empty" }, report.query.range === "all" && view.origin === "all" ? t("emptyFirst") : t("empty")));
  }
  const trend = { hour: "trendHour", day: "trendDay", week: "trendWeek" } as const;
  content.replaceChildren(section(t("overview"), stats(report.totals), undefined, scopeText(report.query)),
    section(t(trend[report.unit]), h("div", { class: "card" }, chart(report, view.metric)),
      choices(t("metric"), ["tokens", "cost"] as const, view.metric, t, metric => change({ metric }))),
    section(t("details"), table(report, view.dimension), choices(t("groupBy"), DIMENSIONS, view.dimension, t, dimension => change({ dimension }))),
    priceLine());
}

let { locale } = panel.environment;
panel.onEnvironment(environment => {
  // 深浅和主题由 CSS 处理，只有换了语言才重画。
  if (environment.locale === locale) return;
  ({ locale } = environment);
  render();
});

render();
const { state } = await panel.ready;
view = { ...view, ...state as Partial<Saved> | undefined };
panel.onMessage(async (payload, channel) => {
  const message = payload as object as ToPage;
  if (channel !== undefined) {
    await sources.receive(message, channel);
    if (message.type === "scan") {
      renderHead();
      renderProgress();
    }
  } else if (message.type === "prices") {
    prices = message;
    calculate();
  }
});
panel.onHosts!(hosts => {
  // 已汇总的电脑退出才需要立即重算。名称、图标或深浅改变时不打断趋势图的悬停。
  const before = sources.snapshots().size;
  sources.sync(hosts, start());
  if (sources.snapshots().size !== before) return calculate();
  renderHead();
  renderProgress();
  if (view.dimension === "host" && report) content.querySelector(".table")?.replaceWith(table(report, "host"));
});
await send({ type: "prices" });
