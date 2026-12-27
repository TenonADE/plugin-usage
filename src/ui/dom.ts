import type { PanelHost } from "@tenonade/protocol/panel";
import type { Dimension, Metric, Query, Report, ToPage } from "../messages.ts";
import { harnessName, t } from "./text.ts";

export interface View extends Query {
  metric: Metric;
  dimension: Dimension | "kind";
  interval: number;
  filters: Partial<Record<Dimension, string>>;
}
export interface Dashboard {
  report: Report;
  view: View;
  hosts: PanelHost[];
  prices?: Extract<ToPage, { type: "prices" }>;
  mobile: boolean;
  details: boolean;
}

export const esc = (value: string | number) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
export const icon = (name: string, cls = "") => `<svg class="icon ${cls}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
export const tiny = (name: string) => icon(name, "tiny");
const assistants = ["codex", "claude", "pi", "agy", "grok", "cursor"];
export const brand = (key: string) => icon(assistants.includes(key) ? key : "Robot", "brand");
export const color = (i: number) => `var(--c${i % 8})`;
export const series = (key: string) => color(assistants.includes(key) ? assistants.indexOf(key) : 7);
export const dot = (color: string) => `<i class="dot" style="--dot:${color}"></i>`;
export const aria = (label: string) => `aria-label="${esc(label)}" title="${esc(label)}"`;
export const pressed = (active: boolean) => `aria-pressed="${active}"`;
export const data = (action: string, value: string | number = "") => `data-act="${action}" data-value="${esc(value)}"`;
/** 调用方只把已转义的文案或组件传给 body。来自主机的所有字段在边界处转义。 */
export const button = (action: string, value: string | number, body: string, cls = "", attrs = "") =>
  `<button type="button" class="${cls}" ${data(action, value)} ${attrs}>${body}</button>`;
export const action = (act: string, value: string | number, name: string, label: string, cls = "", extra = "") =>
  button(act, value, icon(name), "square " + cls, aria(label) + " " + extra);
export const chip = (menu: string, name: string, label: string, cls = "") => button("menu", menu,
  icon(name) + `<span>${esc(label)}</span>` + tiny("CaretDown"), "trigger " + cls, 'aria-haspopup="dialog"');
export const option = (act: string, value: string | number, body: string, on = false, end = "") => button(act, value,
  body + '<span class="flex"></span>' + end + (on ? icon("Check", "tick") : ""), "option", pressed(on));
export const segment = <T extends string>(label: string, action: string, selected: string, values: readonly T[], name: (v: T) => string, cls = "") =>
  `<div role="group" aria-label="${label}" class="segment ${cls}">${values.map(v => button(action, v, name(v), "", pressed(v === selected))).join("")}</div>`;
export function computer(host: PanelHost) {
  return `<span class="computer" data-computer="${esc(host.id)}" title="${esc(host.name)}">${host.icon ? `<img src="${esc(host.icon)}" alt="">` : icon("Desktop")}
    <span>${esc(host.name)}</span>${host.localMark ? `<img class="local-mark" src="${esc(host.localMark.icon)}" alt="${esc(host.localMark.label)}" title="${esc(host.localMark.label)}">` : ""}</span>`;
}
export const findHost = (d: Dashboard, key: string) => d.hosts.find(h => h.id === key);
export function nameOf(d: Dashboard, field: Dimension, key: string) {
  if (field === "host") return findHost(d, key)?.name ?? t("offline");
  if (field === "harness") return harnessName(key);
  if (field === "model") return key || t("unknownModel");
  return key.split(/[\\/]/).filter(Boolean).pop() || key || t("noProject");
}
export function entity(d: Dashboard, field: Dimension, key: string, path = false) {
  const host = field === "host" && findHost(d, key);
  if (host) return computer(host);
  const mark = field === "harness" ? brand(key) : icon(field === "project" ? "Folder" : "Cube");
  const name = nameOf(d, field, key);
  return `<span class="entity" title="${esc(key || name)}">${mark}<span>${esc(name)}</span>
    ${path && field === "project" && key ? `<span class="path">${esc(key)}</span>` : ""}</span>`;
}

type TipRow = [string, string, string?];
export function tip(title: string, rows: TipRow[], note = "") {
  const html = `<div class="tip-title">${esc(title)}</div>` +
    rows.map(([label, amount, color]) => `<div class="tip-line">${color ? dot(color) : ""}<span>${esc(label)}</span><b>${esc(amount)}</b></div>`).join("") +
    (note ? `<div class="tip-foot">${esc(note)}</div>` : "");
  return `data-tip="${esc(html)}"`;
}
