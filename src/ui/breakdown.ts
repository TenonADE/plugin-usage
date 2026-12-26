import { DIMENSIONS, type Dimension, type Group, type Metric, type Totals } from "../messages.ts";
import { hitRate, sum } from "../report.ts";
import { type Dashboard, aria, brand, button, color, data, dot, entity, esc, nameOf, segment, series, tiny } from "./dom.ts";
import { type Field, costNote, count, display, percent, t, tr, unpriced, value } from "./text.ts";

export const fields = ["requests", "tokens", "input", "cacheRead", "cacheWrite", "output", "hit", "cost"] as const;
export type Sort = { key: Field | "name"; asc: boolean };
export const fieldName = (key: Field) => t(key === "cost" ? "estimate" : key);
export function sortRows(rows: Group[], { key, asc }: Sort, label: (v: Group) => string) {
  const missing = (r: Group) => key === "cost" ? unpriced(r) : key === "hit" && hitRate(r) === undefined;
  return [...rows].sort((a, b) => {
    if (missing(a) !== missing(b)) return missing(a) ? 1 : -1;
    return (asc ? 1 : -1) * (key === "name" ? label(a).localeCompare(label(b)) : value(a, key) - value(b, key));
  });
}
const nouns = (dimension: Dimension | "kind") => ({
  harness: tr("个助手", "assistants"), project: tr("个项目", "projects"), model: tr("个模型", "models"),
  host: tr("台电脑", "computers"), kind: tr("种类型", "types"),
})[dimension];

function categories(v: Totals): Group[] {
  return (["cacheRead", "input", "cacheWrite", "output"] as const).map(key => ({
    ...v, key: t(key), cacheRead: 0, input: v[key], cacheWrite: 0, output: 0,
  }));
}

export function distribution(d: Dashboard) {
  const { view, report, mobile } = d;
  const dim = view.dimension;
  const metric: Metric = dim === "kind" ? "tokens" : view.metric;
  const other: Metric = metric === "cost" ? "tokens" : "cost";
  const total = value(report.totals, metric);
  const raw = dim === "kind" ? categories(report.totals) : report.groups[dim].rows;
  const sorted = sortRows(raw, { key: metric, asc: false }, r => r.key);
  const extra = sorted.length > 5 ? sorted.slice(4) : [];
  const more = { ...sum(extra), key: tr(`其他 ${extra.length} 项`, `${extra.length} others`) };
  const rows = extra.length ? [...sorted.slice(0, 4), more] : sorted;
  let off = 0;
  const ring: string[] = [];
  const list = rows.map((r, i) => {
    const part = total ? value(r, metric) / total : 0;
    const shade = r === more ? color(7) : dim === "harness" ? series(r.key) : color(i);
    const gap = rows.length === 1 ? 0 : Math.min(part * 14, .55);
    const arc = Math.max(0, part * 100 - gap);
    const act = r === more ? "details" : "pick-" + dim;
    if (part) ring.push(`<circle cx="60" cy="60" r="49" pathLength="100" stroke="${shade}" fill="none" stroke-width="15"
      stroke-dasharray="${arc} ${100 - arc}" stroke-dashoffset="${-off - gap / 2}" transform="rotate(-90 60 60)" data-slice="${i}"
      ${dim === "kind" ? "" : data(act, r.key)}/>`);
    off += part * 100;
    const label = r === more || dim === "kind" ? r.key : nameOf(d, dim, r.key);
    const name = dim === "host" && r !== more ? entity(d, dim, r.key) : `<span>${esc(label)}</span>`;
    const secondary = dim === "kind" ? "" : `<span class="${r.unpriced ? "unpriced" : ""}">${esc(display(r, other))}</span>`;
    const cells = `<span class="key">${dot(shade)}${name}</span><b>${esc(display(r, metric))}</b>${secondary}<span>${metric === "cost" && unpriced(r) ? "—" : esc(percent(part))}</span>`;
    const title = dim === "project" && r.key ? r.key : label;
    const attrs = `data-item="${i}" title="${esc(title + (dim !== "kind" && r.unpriced ? " · " + costNote(r) : ""))}"`;
    const row = dim === "kind" ? `<div class="dist-row" ${attrs}>${cells}</div>` :
      button(act, r.key, cells, "dist-row", attrs + (dim === "harness" ? ` data-series="${esc(r.key)}"` : ""));
    return `<div role="row">${row}</div>`;
  }).join("");
  const tabs = segment(t("group"), "group", dim, [...DIMENSIONS, "kind"] as const, t, "group-tabs");
  const top = sorted[0]!;
  const label = dim === "kind" ? top.key : nameOf(d, dim, top.key);
  const main = fieldName(metric);
  const full = button("details", "", (mobile ? tr("查看全部", "View all") : t("allDetails")) + tiny("CaretRight"),
    mobile ? "mobile-more" : "text-btn all-details", aria(t("allDetails")) + ` data-short="${t("breakdown")}"`);
  return `<section class="card breakdown ${dim === "kind" ? "kinds" : ""}"><div class="card-top">
    <h2>${t("breakdown")}</h2>${mobile ? full : ""}${tabs}</div>
    <div class="pie-overview"><div class="donut"><svg viewBox="0 0 120 120" class="pie" aria-hidden="true">
    <circle cx="60" cy="60" r="49" fill="none" stroke-width="15" stroke="var(--field)"/>${ring.join("")}</svg>
    <div class="pie-label"><b>${sorted.length}</b><small>${nouns(dim)}</small></div></div>
    <div class="leading"><div class="leading-cap">${tr(main + " 最多", "Top " + main.toLowerCase())}</div>
    <strong>${dim === "harness" ? brand(top.key) : dot(color(0))}<span title="${esc(label)}">${esc(label)}</span></strong>
    <div class="leading-note">${esc(display(top, metric))}${metric === "tokens" ? " Token" : ""}<i>·</i>${esc(percent(total ? value(top, metric) / total : 0))}</div></div></div>
    <div class="dist-list" role="table" aria-label="${t(dim)}"><div class="dist-row columns-head" role="row">
    <span>${t(dim)}</span><span>${main}</span>${dim === "kind" ? "" : `<span>${t(other)}</span>`}<span>${t("share")}</span></div>${list}</div>
    ${mobile ? "" : full}</section>`;
}

export function details(d: Dashboard, order: Sort) {
  const { report, view } = d;
  const dim = view.dimension === "kind" ? "harness" : view.dimension;
  const rows = sortRows(report.groups[dim].rows, order, row => nameOf(d, dim, row.key));
  const tabs = segment(t("group"), "group", dim, DIMENSIONS, t, "group-tabs");
  const note = report.totals.unpriced ? `<div class="warning">${costNote(report.totals)}</div>` : "";
  const { key, asc } = order;
  if (d.mobile) {
    const field = key === "name" ? view.metric : key;
    const total = (["tokens", "cost", "requests"] as const).map(k =>
      `<div><small>${fieldName(k)}</small><strong>${esc(display(report.totals, k))}</strong></div>`).join("");
    const items = rows.map((row, i) => {
      const rest = fields.filter(k => k !== field).map(k =>
        `<div><span>${fieldName(k)}</span><strong>${esc(display(row, k))}</strong></div>`).join("");
      return `<details class="report-row" ${i ? "" : "open"}><summary>${entity(d, dim, row.key)}
        <b>${esc(display(row, field))}</b>${tiny("CaretDown")}</summary>
        <div class="report-inner">${rest}${row.unpriced ? `<span class="warn-text">${costNote(row)}</span>` : ""}
        ${button("pick-" + dim, row.key, tr("只看此" + t(dim), "Filter by this " + t(dim).toLowerCase()) + tiny("CaretRight"), "text-btn")}</div></details>`;
    }).join("");
    return `<section class="card mobile-total">${total}</section><div class="m-groups">${tabs}</div>
      <div class="report-heading"><span>${rows.length} ${nouns(dim)}</span>
      ${button("menu", "sort", fieldName(field) + tiny(asc ? "ArrowUp" : "ArrowDown"), "mobile-date")}</div>
      ${note}<section class="card report-list">${items}</section>`;
  }
  const head = (["name", ...fields] as const).map(k => {
    const label = k === "name" ? t(dim) : fieldName(k);
    return `<th scope="col" ${key === k ? `aria-sort="${asc ? "ascending" : "descending"}"` : ""}>
      ${button("sort", k, label + (key === k ? tiny(asc ? "ArrowUp" : "ArrowDown") : ""), "sort-head")}</th>`;
  }).join("");
  function line(row: Totals, name: string) {
    const cells = fields.map(k => {
      const title = k === "cost" ? costNote(row) || display(row, k) : k === "hit" ? display(row, k) : count(value(row, k));
      return `<td class="${k === key ? "ordered" : ""} ${k === "cost" && row.unpriced ? "warn-text" : ""}" title="${esc(title)}">${esc(display(row, k))}</td>`;
    }).join("");
    return `<tr><th scope="row">${name}</th>${cells}</tr>`;
  }
  return `<div class="detail-head">${button("back", "", tiny("ArrowLeft") + t("overview"), "text-btn")}<h2>${t("details")}</h2>
    <span class="flex"></span>${tabs}</div>${note}
    <div class="table-scroll card" tabindex="0" role="region" aria-label="${t("details")}"><table><thead><tr>${head}</tr></thead>
    <tbody>${rows.map(row => line(row, button("pick-" + dim, row.key, entity(d, dim, row.key, true), "row-pick"))).join("")}</tbody>
    <tfoot>${line(report.totals, t("total"))}</tfoot></table></div>`;
}
