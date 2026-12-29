// 只有插件页面存在时才订阅用量。查看设备负责去重、计价和按本地日期汇总。
import type { PanelHost } from "@tenonade/protocol/panel";
import { merge } from "../merge.ts";
import { type Dimension, type Metric, type Origin, type Range, type ToPage, type ToProcess } from "../messages.ts";
import { pricer } from "../prices.ts";
import { historyStart, midnight, summarize } from "../report.ts";
import { details, distribution, type Sort } from "./breakdown.ts";
import { activity, bucketDetail, chart } from "./chart.ts";
import { Calendar, controls, filtered, footer, header, menuBody, progress } from "./controls.ts";
import { type Dashboard, type View, button, computer, icon } from "./dom.ts";
import { Layers, notify, scroll } from "./layers.ts";
import { Sources } from "./sources.ts";
import { cacheDetail, metrics, summary } from "./summary.ts";
import { rangeName, t, tr, unpriced } from "./text.ts";

const panel = window.tenonPanel;
const mobile = document.documentElement.dataset.device === "phone";
const top = document.querySelector<HTMLElement>("#top")!;
const status = document.querySelector<HTMLElement>("#progress")!;
const content = document.querySelector<HTMLElement>("#content")!;
const send = (message: ToProcess, channel?: number) => panel.send(message, channel);
let view: View = { range: "7d", origin: "all", filters: {}, metric: "tokens", dimension: "harness", interval: 5 };
let sort: Sort = { key: "tokens", asc: false };
const back: { view: View; top: number }[] = [];
let detail = false, detailTop = 0;
let hosts: PanelHost[] = [];
let waitingForHosts = true;
const excluded = new Set<string>();
let prices: Dashboard["prices"];
let report = summarize(view, [], () => undefined, Date.now());
let from = historyStart(view, Date.now());
let calendar: Calendar;
let deferred = false;
let automatic = false, visible = true, intersecting = false;
let timer: number | undefined;
const sources = new Sources(send, changed);
const layers = new Layers(mobile, () => queueMicrotask(() => {
  if (deferred && !layers.name) render(true);
}));
const dashboard = (): Dashboard => ({ report, view, mobile, details: detail, prices, hosts });
const busy = () => sources.list.some(s => s.pending);
const scan = () => !automatic && sources.list.some(s => s.scan?.running);
const included = () => hosts.filter(host => !excluded.has(host.id));

const overview = () => visible && document.visibilityState === "visible" && !detail;

function schedule() {
  const active = overview() && intersecting &&
    view.interval && !busy() && sources.list.some(s => s.host.channel !== undefined && s.host.status !== "offline");
  if (!active) {
    clearTimeout(timer);
    timer = undefined;
  } else if (timer === undefined) {
    timer = window.setTimeout(() => {
      timer = undefined;
      refresh(true);
    }, view.interval * 1000);
  }
}

function refresh(auto: boolean) {
  if (busy()) return;
  automatic = auto;
  for (const source of sources.list) sources.query(source, from, true);
  if (!auto) renderStatus();
  schedule();
}

function save() {
  // 项目路径、主机名和临时筛选条件不作为插件状态发送给其他设备。
  const { range, origin, metric, dimension, interval, start, end } = view;
  panel.update({ state: { range, origin, metric, dimension, interval,
    ...(range === "custom" && start !== undefined && end !== undefined ? { start, end } : {}) } });
}

function renderStatus() {
  const html = header(dashboard(), sources, !!back.length, scan());
  if (!layers.name && top.dataset.layout !== html) {
    top.innerHTML = html;
    top.dataset.layout = html;
  } else if (layers.name) {
    const holder = document.createElement("template");
    holder.innerHTML = html;
    const stamp = top.querySelector(".stamp");
    if (stamp) stamp.textContent = holder.content.querySelector(".stamp")?.textContent ?? "";
  }
  const previous = rangeName(report.query.range), next = rangeName(view.range);
  const reading = sources.switching && previous !== next ?
    `<p class="warning">${tr(`正在读取“${next}”，下方仍显示“${previous}”的用量。`, `Loading ${next}. Still showing ${previous}.`)}</p>` : "";
  status.innerHTML = reading + progress(sources, automatic);
  content.setAttribute("aria-busy", String(sources.switching));
}

function body(d: Dashboard, loading: boolean) {
  const { totals } = report;
  if (detail) return details(d, sort);
  if (!totals.requests) {
    const action = filtered(view) ? button("clear", "all", t("clear"), "primary") : button("range", "all", tr("查看全部时间", "View all time"), "primary");
    const why = loading ? t("ready") + "…" : !included().length ? tr("没有可汇总的电脑", "No computers selected") : t("empty");
    return `<section class="card empty">${icon("ChartBar")}<h2>${why}</h2>
      ${!loading && (filtered(view) || view.range !== "all") ? `<p>${action}</p>` : ""}</section>`;
  }
  if (view.metric === "cost" && unpriced(totals)) {
    return metrics(d) + `<section class="card empty">${icon("Coins")}<h2>${t("noPrice")}</h2>
      <p>${tr("没有可用的模型价格，Token 和请求数已保留。", "No model prices available. Tokens and requests are still counted.")}</p>
      ${button("metric", "tokens", tr("查看 Token 用量", "View tokens"), "primary")}</section>`;
  }
  return metrics(d) + `<div class="dashboard">${chart(d)}${distribution(d)}${activity(report)}</div>`;
}

function render(keep: boolean, calculate = true) {
  deferred = false;
  const restore = keep && layers.hasTip;
  layers.hideTip();
  const y = keep ? scroll.scrollTop : 0;
  const x = keep ? content.querySelector(".hm-wrap")?.scrollLeft : undefined;
  const table = keep ? content.querySelector(".table-scroll")?.scrollLeft : undefined;
  const focus = document.activeElement instanceof HTMLElement && content.contains(document.activeElement) ? document.activeElement.dataset : undefined;
  if (calculate) {
    // 历史还在传输时保留旧的日期范围，但勾选电脑和筛选必须立即生效。
    const query = sources.switching ? { ...report.query, filters: view.filters, origin: view.origin } : view;
    report = summarize(query, merge(sources.snapshots(), from), pricer(prices?.prices ?? {}), Date.now());
  }
  const d = dashboard();
  renderStatus();
  content.className = detail ? "view-details" : "view-stats";
  const loading = !report.totals.requests && (waitingForHosts ||
    sources.list.some(s => (!s.rows && s.pending) || s.host.status === "opening"));
  const showSummary = !detail && !loading && sources.list.some(s => s.rows);
  content.innerHTML = (showSummary ? summary(d) : "") + controls(d) + body(d, loading) + footer(d);
  scroll.scrollTop = y;
  const heatmap = content.querySelector(".hm-wrap");
  if (heatmap) heatmap.scrollLeft = x ?? heatmap.scrollWidth;
  const grid = content.querySelector(".table-scroll");
  if (grid && table !== undefined) grid.scrollLeft = table;
  if (focus?.act) {
    [...content.querySelectorAll<HTMLElement>("[data-act]")].find(el =>
      el.dataset.act === focus.act && el.dataset.value === focus.value)?.focus({ preventScroll: true });
  }
  if (restore) layers.restoreTip();
  schedule();
}

function changed(dataChanged: boolean) {
  if (!busy()) automatic = false;
  const newDay = report.history[364]!.at !== midnight(Date.now());
  // 最后一台首读失败也要收起“正在读取”，无变化的自动刷新仍只更新状态。
  const readFailed = !report.totals.requests && sources.list.some(s => s.failed && !s.rows);
  if (dataChanged || newDay || readFailed) {
    // 浮层内的时段和日期保持不动，关闭后再显示新记录。
    if (layers.name) deferred = true;
    else return render(true);
  }
  renderStatus();
  schedule();
}

function sync() {
  const selected = included();
  if (view.filters.host !== undefined && !selected.some(h => h.id === view.filters.host)) {
    const filters = { ...view.filters };
    delete filters.host;
    view = { ...view, filters };
  }
  sources.sync(selected, from, overview());
  render(true);
}

function change(patch: Partial<View>, keep = false) {
  layers.close(false);
  view = { ...view, ...patch };
  save();
  const start = historyStart(view, Date.now());
  // 缩短范围和切换筛选直接复用本地快照。只有向更早的历史扩展才发起请求。
  if (start < from) {
    from = start;
    for (const source of sources.list) sources.query(source, from, false);
  }
  const newRange = patch.range !== undefined && !sources.switching;
  render(keep, deferred || newRange || patch.origin !== undefined || patch.filters !== undefined);
}

function drill(start: number, end = start) {
  if (back.length === 20) back.shift();
  back.push({ view, top: scroll.scrollTop });
  change({ range: "custom", start, end });
}
function goBack() {
  if (layers.name) return layers.close();
  if (detail) {
    detail = false;
    render(false);
    scroll.scrollTop = detailTop;
    return;
  }
  const last = back.pop();
  if (last) {
    change({ ...last.view, interval: view.interval });
    scroll.scrollTop = last.top;
  } else if (mobile) window.dispatchEvent(new Event("usage-close"));
}

function open(name: string, anchor: Element, index = 0) {
  const d = dashboard();
  const html = name === "cache" ? cacheDetail(report, index)
    : name === "period" ? bucketDetail(d, index)
    : name === "date" ? calendar.render(mobile || innerWidth < 660)
    : menuBody(name, d, sort, new Set(included().map(h => h.id)));
  layers.open(name, html, anchor);
}

document.addEventListener("click", event => {
  const target = (event.target as Element).closest<HTMLElement>("[data-act]");
  if (!target) return;
  const { act, value = "" } = target.dataset;
  const i = Number(value);
  if (act === "menu") {
    if (layers.name === value) return layers.close();
    if (value === "date") calendar = new Calendar(report);
    return open(value, target);
  }
  if (act === "cache" || act === "period") return open(act, target, i);
  if (act === "pickDate" || act === "month") {
    if (act === "pickDate") calendar.pick(i);
    else calendar.step(i);
    return open("date", target);
  }
  if (act === "include") {
    if (excluded.has(value)) excluded.delete(value);
    else {
      if (included().length < 2) return notify(tr("至少选择一台电脑", "Select at least one computer"));
      excluded.add(value);
    }
    sync();
    return open("hosts", target);
  }
  if (act === "bucket" && (mobile || report.unit === "hour")) return open("period", target, i);
  if (act === "close") return layers.close();
  layers.close(false);
  if (act?.startsWith("pick-")) {
    const key = act.slice(5) as Dimension;
    detail = false;
    return change({ filters: { ...view.filters, [key]: value } });
  }
  switch (act) {
    case "back": return goBack();
    case "refresh": return refresh(false);
    case "cancel":
      for (const s of sources.list) {
        if (s.scan?.running && (!value || s.host.channel === i)) void send({ type: "cancel" }, s.host.channel).catch(() => notify(t("failed")));
      }
      return;
    case "interval":
      clearTimeout(timer);
      timer = undefined;
      view = { ...view, interval: i };
      save();
      renderStatus();
      return schedule();
    case "price": return void send({ type: "updatePrices" }).catch(() => notify(t("priceFailed")));
    case "group": return change({ dimension: value as View["dimension"] }, true);
    case "metric":
      sort = { key: value as Metric, asc: false };
      return change({ metric: value as Metric }, true);
    case "range":
      back.length = 0;
      return change({ range: value as Range, start: undefined, end: undefined });
    case "origin": return change({ origin: value as Origin });
    case "clear": {
      if (value === "all") return change({ filters: {}, origin: "all" });
      const filters = { ...view.filters };
      delete filters[value as Dimension];
      return change({ filters });
    }
    case "day": return drill(i);
    case "bucket":
    case "drill": {
      const b = report.buckets[i]!;
      return drill(b.at, b.end);
    }
    case "apply": return drill(calendar.start, calendar.end);
    case "details":
      detailTop = scroll.scrollTop;
      detail = true;
      sort = { key: view.metric, asc: false };
      return render(false, false);
    case "sort":
      sort = { key: value as Sort["key"], asc: sort.key === value && !sort.asc };
      return render(true, false);
  }
});

function visibility(active: boolean) {
  visible = active;
  schedule();
}
document.addEventListener("visibilitychange", schedule);
window.addEventListener("pagehide", () => visibility(false));
window.addEventListener("pageshow", () => visibility(true));
window.addEventListener("usage-active", e => visibility((e as CustomEvent<boolean>).detail));
window.addEventListener("usage-back", goBack);
new IntersectionObserver(entries => {
  intersecting = !!entries[entries.length - 1]?.isIntersecting;
  schedule();
}).observe(scroll);

async function start() {
  const { state } = await panel.ready;
  view = { ...view, ...state as Partial<View> | undefined };
  from = historyStart(view, Date.now());
  sort = { key: view.metric, asc: false };
  let { locale } = panel.environment;
  render(false);
  panel.onEnvironment(env => {
    if (locale !== env.locale) {
      locale = env.locale;
      layers.close(false);
      render(true, false);
    }
  });
  panel.onMessage(async (payload, channel) => {
    const message = payload as object as ToPage;
    if (channel !== undefined) {
      await sources.receive(message, channel);
      if (message.type === "scan" && (!automatic || !message.running)) renderStatus();
    } else if (message.type === "prices") {
      prices = message;
      changed(true);
    }
  });
  panel.onHosts!(next => {
    const same = !waitingForHosts && next.length === hosts.length && next.every((h, i) => {
      const previous = hosts[i]!;
      return h.id === previous.id && h.channel === previous.channel && h.status === previous.status && h.name === previous.name;
    });
    waitingForHosts = false;
    hosts = next;
    // 主题改变也会收到新的主机图标，此时不重建图表和交互。
    if (same) {
      sources.sync(included(), from, overview());
      renderStatus();
      for (const el of document.querySelectorAll<HTMLElement>("[data-computer]")) {
        const h = hosts.find(v => v.id === el.dataset.computer);
        if (h) el.outerHTML = computer(h);
      }
    } else sync();
  });
  await send({ type: "prices" }).catch(() => notify(t("priceFailed")));
}
void start();
