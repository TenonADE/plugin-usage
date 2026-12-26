// 按查看设备的本地日历分桶。历史、对比期和所选范围共享同一份去重、计价后的记录。
import { DIMENSIONS, type Bucket, type Dimension, type Group, type Query, type Report, type Totals } from "./messages.ts";
import type { Row } from "./merge.ts";
import { MATCH_MS } from "./merge.ts";

export const empty = (): Totals => ({ requests: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0, unpriced: 0 });
export const tokensOf = ({ input, cacheRead, cacheWrite, output }: Pick<Totals, "input" | "cacheRead" | "cacheWrite" | "output">) =>
  input + cacheRead + cacheWrite + output;
export const hitRate = ({ input, cacheRead, cacheWrite }: Totals) => {
  const sent = input + cacheRead + cacheWrite;
  return sent ? cacheRead / sent : undefined;
};

export function add(total: Totals, item: Totals) {
  total.requests += item.requests;
  total.input += item.input;
  total.cacheRead += item.cacheRead;
  total.cacheWrite += item.cacheWrite;
  total.output += item.output;
  total.cost += item.cost;
  total.unpriced += item.unpriced;
  return total;
}
export const sum = (items: Totals[]) => items.reduce(add, empty());

export function midnight(at: number, days = 0) {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
}
const span = (first: number, last: number) => Math.round((last - first) / 86_400_000) + 1;
const lengths = { today: 1, "7d": 7, "30d": 30, "90d": 90, "1y": 365 };
export function since({ range, start }: Query, now: number) {
  if (range === "all") return 0;
  return range === "custom" ? midnight(start ?? now) : midnight(now, 1 - lengths[range]);
}
function bounds(query: Query, now: number) {
  const last = midnight(query.range === "custom" ? query.end ?? now : now);
  const first = Math.min(since(query, now), last);
  return { first, last, previousStart: first ? midnight(first, -span(first, last)) : 0 };
}
export function historyStart(query: Query, now: number) {
  return Math.max(0, Math.min(midnight(now, -364), bounds(query, now).previousStart) - MATCH_MS);
}

function bucket(at: number, end = at): Bucket {
  return { at, end, ...empty(), harnesses: {} };
}
function stack(target: Bucket, key: string, value: Bucket["harnesses"][string]) {
  if (!Object.prototype.hasOwnProperty.call(target.harnesses, key)) {
    Object.defineProperty(target.harnesses, key, { value: { ...value }, enumerable: true });
    return;
  }
  const part = target.harnesses[key]!;
  part.tokens += value.tokens;
  part.requests += value.requests;
  part.cost += value.cost;
  part.unpriced += value.unpriced;
}

function dimensions<T>(create: () => T): Record<Dimension, T> {
  return { harness: create(), model: create(), host: create(), project: create() };
}

export function summarize(query: Query, rows: Iterable<Row>, priceOf: (row: Row) => number | undefined, now: number): Report {
  const { first: start, last, previousStart } = bounds(query, now);
  const until = midnight(last, 1);
  const totals = empty(), previous = empty();
  const groups = dimensions(() => new Map<string, Group>());
  const options = dimensions(() => new Set<string>());
  const daily = new Map<number, Bucket>();
  const hours = Array.from({ length: 24 }, empty);
  const month = midnight(now, -29);
  const hourly: Bucket[] = [];
  // 夏令时切换日保留真实存在的小时，活跃时段则按钟表上的小时统计。
  if (start === last) {
    for (let at = start; at < until; at += 3_600_000) hourly.push(bucket(at, last));
  }
  let first = start || last;
  for (const row of rows) {
    if (query.origin !== "all" && !!row.tenon !== (query.origin === "tenon")) continue;
    const keys = { harness: row.harness, model: row.model ?? "", host: row.host, project: row.project ?? "" };
    let matches = true;
    for (const name of DIMENSIONS) {
      options[name].add(keys[name]);
      const selected = query.filters?.[name];
      if (selected !== undefined && selected !== keys[name]) matches = false;
    }
    if (!matches) continue;
    const cost = priceOf(row);
    const { input, cacheRead, cacheWrite, output, calls, at } = row;
    const value = { input, cacheRead, cacheWrite, output, requests: calls, cost: cost ?? 0, unpriced: cost === undefined ? calls : 0 };
    const day = midnight(at);
    let current = daily.get(day);
    if (!current) daily.set(day, current = bucket(day));
    add(current, value);
    if (day >= month && day <= now) add(hours[new Date(at).getHours()]!, value);
    if (at < start || at >= until) {
      if (at < start && at >= previousStart) add(previous, value);
      continue;
    }
    if (!start) first = Math.min(first, day);
    add(totals, value);
    for (const name of DIMENSIONS) {
      const key = keys[name];
      let group = groups[name].get(key);
      if (!group) groups[name].set(key, group = { ...empty(), key });
      add(group, value);
    }
    if (hourly.length) {
      current = hourly[Math.floor((at - start) / 3_600_000)]!;
      add(current, value);
    }
    stack(current, row.harness, { tokens: tokensOf(value), requests: calls, cost: value.cost, unpriced: value.unpriced });
  }

  const days = span(first, last);
  const unit = hourly.length ? "hour" : days > 92 ? "week" : "day";
  const buckets = hourly;
  if (!hourly.length) {
    for (let at = first; at <= last; at = midnight(at, 1)) {
      if (unit === "day") buckets.push(daily.get(at) ?? bucket(at));
      else {
        const tail = buckets[buckets.length - 1];
        const week = tail && at <= tail.end ? tail : bucket(at, Math.min(last, midnight(at, 6)));
        if (week !== tail) buckets.push(week);
        const item = daily.get(at);
        if (item) {
          add(week, item);
          for (const [name, value] of Object.entries(item.harnesses)) stack(week, name, value);
        }
      }
    }
  }
  const history = Array.from({ length: 365 }, (_, i) => {
    const at = midnight(now, i - 364);
    return daily.get(at) ?? { at, ...empty() };
  });
  const report: Report = {
    query, first, last, days, totals, previous, unit, buckets, hours, history,
    groups: dimensions(() => ({ rows: [] })), options: dimensions(() => []),
  };
  for (const name of DIMENSIONS) {
    report.groups[name].rows = [...groups[name].values()];
    report.options[name] = [...options[name]].sort();
  }
  return report;
}
