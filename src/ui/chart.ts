// 按助手堆叠的柱状图。颜色跟着助手走，筛选后不变。
import type { Report } from "../messages.ts";
import { h } from "./dom.ts";
import { compact, date, harnessName, money, t } from "./text.ts";

export type Metric = "tokens" | "cost";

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

export function chart({ buckets, unit }: Report, metric: Metric) {
  const format = metric === "cost" ? money : compact;
  const present = [...new Set(buckets.flatMap(({ harnesses }) => Object.keys(harnesses)))]
    .sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  const sums = buckets.map(({ harnesses }) => Object.values(harnesses).reduce((sum, value) => sum + value[metric], 0));
  const top = ceiling(Math.max(...sums));
  const tooltip = h("div", { class: "tooltip", hidden: "" });
  const plot = h("div", { class: "plot" },
    ...[1, 0.5, 0].map(step => h("div", { class: "grid", style: `bottom:${step * HEIGHT}px` }, h("span", {}, step ? format(top * step) : "0"))));

  const columns = buckets.map(({ at, harnesses }, index) => {
    const parts = present.filter(name => harnesses[name]?.[metric]);
    const summary = `${label(at, unit, true)} ${format(sums[index]!)}`;
    const column = h("button", { class: "column", type: "button", "aria-label": summary },
      h("span", { class: "bar", style: `height:${sums[index]! / top * HEIGHT}px` },
        // 从上往下排，第一个系列贴着底线。flex-grow 合计小于 1 时填不满，所以用百分数。
        ...parts.toReversed().map(name => h("span", { class: "segment series-" + series(name), style: `flex-grow:${harnesses[name]![metric] / sums[index]! * 100}` }))));
    const show = () => {
      tooltip.replaceChildren(h("div", { class: "tooltip-title" }, label(at, unit, true)),
        ...parts.map(name => h("div", { class: "tooltip-row" }, swatch(name), h("span", {}, harnessName(name)), h("b", {}, format(harnesses[name]![metric])))),
        h("div", { class: "tooltip-row tooltip-total" }, h("span", {}, metric === "cost" ? t("estimate") : t("total")), h("b", {}, format(sums[index]!))));
      tooltip.hidden = false;
      const space = plot.clientWidth - tooltip.offsetWidth;
      const center = column.offsetLeft + column.offsetWidth / 2;
      // 放在柱子旁边，不挡住正在看的这一根。
      const right = center + 14;
      tooltip.style.left = Math.max(0, right > space ? center - 14 - tooltip.offsetWidth : right) + "px";
    };
    column.addEventListener("pointerenter", show);
    column.addEventListener("focus", show);
    column.addEventListener("pointerleave", () => { tooltip.hidden = true; });
    column.addEventListener("blur", () => { tooltip.hidden = true; });
    return column;
  });
  plot.append(h("div", { class: "columns" }, ...columns), tooltip);

  // 日期太密会叠在一起，最多标七个。
  const every = Math.ceil(buckets.length / 7);
  const axis = h("div", { class: "axis", "aria-hidden": "true" }, ...buckets.map(({ at }, index) =>
    h("span", {}, index % every === 0 && h("span", {}, label(at, unit)))));
  const legend = present.length > 1 && h("div", { class: "legend" }, ...present.map(name => h("span", {}, swatch(name), harnessName(name))));
  return h("div", { class: "chart" }, legend, plot, axis);
}
