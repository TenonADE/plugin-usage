// 按时间、助手、模型和项目汇总。
import type { Bucket, Group, Query, Report, Totals } from "./messages.ts";
import type { Row } from "./merge.ts";

/** 每种分组最多列出这么多行，其余只报数量。 */
const ROWS = 100;
/** 超过这么多天时按周画，否则柱子太细。 */
const DAYS = 92;

/** 所有时区的零点都落在一刻钟上，先按它归并再分到各天。 */
const QUARTER = 900_000;

const empty = (): Totals => ({ requests: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0, unpriced: 0 });
export const tokensOf = ({ input, cacheRead, cacheWrite, output }: Pick<Totals, "input" | "cacheRead" | "cacheWrite" | "output">) =>
  input + cacheRead + cacheWrite + output;

/** 用本地日期推进，夏令时切换的那天不会错位。 */
const midnight = (at: number, days = 0) => {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
};

export function since({ range }: Query, now: number) {
  return range === "all" ? 0 : midnight(now, range === "today" ? 0 : range === "7d" ? -6 : -29);
}

export function summarize(query: Query, rows: Iterable<Row>, priceOf: (row: Row) => number | undefined, now: number): Report {
  const totals = empty();
  const groups = { harness: new Map<string, Totals>(), model: new Map<string, Totals>(), project: new Map<string, Totals>(), host: new Map<string, Totals>() };
  const quarters = new Map<number, Bucket["harnesses"]>();
  for (const row of rows) {
    if (query.origin !== "all" && !!row.tenon !== (query.origin === "tenon")) continue;
    const { harness } = row;
    const cost = priceOf(row);
    for (const [name, key] of [["harness", harness], ["model", row.model ?? ""], ["project", row.project ?? ""], ["host", row.host]] as const) {
      let group = groups[name].get(key);
      if (!group) groups[name].set(key, group = empty());
      add(group, row, cost);
    }
    add(totals, row, cost);
    const quarter = Math.floor(row.at / QUARTER) * QUARTER;
    let bucket = quarters.get(quarter);
    if (!bucket) quarters.set(quarter, bucket = {});
    const value = bucket[harness] ??= { tokens: 0, requests: 0, cost: 0, unpriced: 0 };
    value.tokens += tokensOf(row);
    addCost(value, row, cost);
  }
  const top = (map: Map<string, Totals>) => {
    const all: Group[] = [...map].map(([key, value]) => ({ key, ...value })).sort((a, b) => tokensOf(b) - tokensOf(a));
    return { rows: all.slice(0, ROWS), rest: Math.max(0, all.length - ROWS) };
  };
  return { query, totals, ...bucketize(query, quarters, now), groups: { harness: top(groups.harness), model: top(groups.model), project: top(groups.project), host: top(groups.host) } };
}

function add(target: Totals, row: Row, cost: number | undefined) {
  addCost(target, row, cost);
  target.input += row.input;
  target.cacheRead += row.cacheRead;
  target.cacheWrite += row.cacheWrite;
  target.output += row.output;
}

function addCost(target: Pick<Totals, "requests" | "cost" | "unpriced">, row: Row, cost: number | undefined) {
  target.requests += row.calls;
  if (cost === undefined) target.unpriced += row.calls;
  else target.cost += cost;
}

function bucketize(query: Query, quarters: Map<number, Bucket["harnesses"]>, now: number): Pick<Report, "unit" | "buckets"> {
  const today = midnight(now);
  const first = query.range === "all" ? midnight([...quarters.keys()].reduce((first, at) => Math.min(first, at), now)) : since(query, now);
  const days = Math.round((today - first) / 86_400_000) + 1;
  const unit = query.range === "today" ? "hour" : days > DAYS ? "week" : "day";
  const starts: number[] = [];
  if (unit === "hour") for (let at = today; at < midnight(now, 1); at += 3_600_000) starts.push(at);
  else for (let at = first; at <= today; at = midnight(at, unit === "week" ? 7 : 1)) starts.push(at);
  const buckets: Bucket[] = starts.map(at => ({ at, harnesses: {} }));
  for (const [quarter, harnesses] of quarters) {
    const bucket = buckets.findLast(({ at }) => at <= quarter) ?? buckets[0]!;
    for (const [name, { tokens, requests, cost, unpriced }] of Object.entries(harnesses)) {
      const value = bucket.harnesses[name] ??= { tokens: 0, requests: 0, cost: 0, unpriced: 0 };
      value.tokens += tokens;
      value.requests += requests;
      value.cost += cost;
      value.unpriced += unpriced;
    }
  }
  return { unit, buckets };
}
