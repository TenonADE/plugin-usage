// 按助手堆叠的柱状图。颜色跟着助手走，筛选后不变。
import type { Report } from "../messages.ts";
import { h } from "./dom.ts";
import { compact, costNote, costText, date, harnessName, money, t } from "./text.ts";

export type Metric = "tokens" | "cost";
type Value = Report["buckets"][number]["harnesses"][string];

/** 堆叠顺序固定，相邻的颜色按色觉差异校验过。 */
const ORDER = ["codex", "claude", "pi", "agy", "grok"];
const series = (harness: string) => ORDER.includes(harness) ? harness : "other";
const HEIGHT = 160;

/** 取一个好读的上限，刻度是它的一半和全部。 */
function ceiling(value: number) {
  if (!value) return 1;
  const unit = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 4, 5, 6, 8, 10].map(step => step * unit).find(step => step >= value)!;
}

function label(at: number, unit: Report["unit"], long = false) {
  if (unit === "hour") return date(at, { hour: "2-digit", minute: "2-digit" });
  const day = date(at, { month: "short", day: "numeric", ...(long && unit === "day" && { weekday: "short" }) });
  return long && unit === "week" ? day + t("weekOf") : day;
}

export const swatch = (harness: string) => h("span", { class: "swatch series-" + series(harness), "aria-hidden": "true" });

export function chart({ buckets, unit, totals }: Report, metric: Metric) {
  if (metric === "cost" && totals.unpriced === totals.requests) return h("p", { class: "empty" }, t("noPrice"));
  const format = (value: number) => metric === "tokens" ? compact(value) : value >= 1000 ? "$" + compact(value) : money(value);
  const text = (value: Value) => metric === "cost" ? costText(value) : compact(value.tokens);
  const present = [...new Set(buckets.flatMap(({ harnesses }) => Object.keys(harnesses)))]
    .sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  const sums = buckets.map(({ harnesses }) => Object.values(harnesses).reduce((sum, { tokens, requests, cost, unpriced }) => ({
    tokens: sum.tokens + tokens, requests: sum.requests + requests, cost: sum.cost + cost, unpriced: sum.unpriced + unpriced,
  }), { tokens: 0, requests: 0, cost: 0, unpriced: 0 }));
  const top = ceiling(Math.max(...sums.map(sum => sum[metric])));
  const tooltip = h("div", { class: "tooltip", hidden: "" });
  const plot = h("div", { class: "plot" },
    ...[1, 0.5, 0].map(step => h("div", { class: "grid", style: `bottom:${step * HEIGHT}px` }, h("span", {}, step ? format(top * step) : "0"))));

  const columns = buckets.map(({ at, harnesses }, index) => {
    const parts = present.filter(name => harnesses[name]?.[metric]);
    const sum = sums[index]!;
    const note = metric === "cost" ? costNote(sum) : "";
    const summary = [label(at, unit, true), text(sum), note].filter(Boolean).join(" ");
    const column = h("button", { class: "column", type: "button", "aria-label": summary },
      h("span", { class: "bar", style: `height:${sum[metric] / top * HEIGHT}px` },
        // 从上往下排，第一个系列贴着底线。flex-grow 合计小于 1 时填不满，所以用百分数。
        ...parts.toReversed().map(name => h("span", { class: "segment series-" + series(name), style: `flex-grow:${harnesses[name]![metric] / sum[metric] * 100}` }))));
    const show = () => {
      tooltip.replaceChildren(h("div", { class: "tooltip-title" }, label(at, unit, true)),
        ...present.filter(name => harnesses[name]).map(name => h("div", { class: "tooltip-row" }, swatch(name), h("span", {}, harnessName(name)), h("b", {}, text(harnesses[name]!)))),
        h("div", { class: "tooltip-row tooltip-total" }, h("span", {}, metric === "cost" ? t("estimate") : t("total")), h("b", {}, text(sum))),
        note && h("div", { class: "tooltip-note" }, note));
      tooltip.hidden = false;
      const space = plot.clientWidth - tooltip.offsetWidth;
      const center = column.offsetLeft + column.offsetWidth / 2;
      // 放在柱子旁边，不挡住正在看的这一根。
      const right = center + 14;
      tooltip.style.left = Math.max(0, Math.min(space, right > space ? center - 14 - tooltip.offsetWidth : right)) + "px";
    };
    column.addEventListener("pointerenter", show);
    column.addEventListener("focus", show);
    column.addEventListener("pointerleave", () => { tooltip.hidden = true; });
    column.addEventListener("blur", () => { tooltip.hidden = true; });
    return column;
  });
  plot.append(h("div", { class: "columns" }, ...columns), tooltip);

  // 日期随可用宽度减到四个或两个。每根柱子的日期仍可悬停或聚焦查看。
  const every = (count: number) => Math.ceil(buckets.length / count);
  const wide = every(7), medium = every(4), narrow = every(2);
  const axis = h("div", { class: "axis", "aria-hidden": "true" }, ...buckets.map(({ at }, index) => {
    const density = [index % wide === 0 && "wide", index % medium === 0 && "medium", index % narrow === 0 && "narrow"].filter(Boolean);
    return h("span", {}, density.length > 0 && h("span", { class: density.join(" ") }, label(at, unit)));
  }));
  const legend = present.length > 1 && h("div", { class: "legend" }, ...present.map(name => h("span", {}, swatch(name), harnessName(name))));
  return h("div", { class: "chart" }, legend, plot, axis);
}
