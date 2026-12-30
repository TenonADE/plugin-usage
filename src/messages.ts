// 网页和插件进程之间的消息。
import type { DayBlock, Digests } from "./store.ts";
import type { Prices } from "./prices.ts";
export const RANGES = ["today", "7d", "30d", "90d", "1y", "all", "custom"] as const;
export type Range = (typeof RANGES)[number];
/** tenon 是在 Tenon 里打开过的会话，outside 是其余直接运行的。 */
export const ORIGINS = ["all", "tenon", "outside"] as const;
export type Origin = (typeof ORIGINS)[number];

export const DIMENSIONS = ["harness", "project", "model", "host"] as const;
export type Dimension = (typeof DIMENSIONS)[number];
export const METRICS = ["tokens", "cost", "requests"] as const;
export type Metric = (typeof METRICS)[number];
export const INTERVALS = [3, 5, 10, 30, 0] as const;

export interface Query {
  range: Range;
  /** 自选日期，首尾都包含。 */
  start?: number;
  end?: number;
  origin: Origin;
  filters?: Partial<Record<Dimension, string>>;
}

export interface Totals {
  requests: number;
  /** 不含缓存。 */
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  /** 美元，只含有价格的请求。 */
  cost: number;
  /** 其中没有价格的请求数。 */
  unpriced: number;
}

export interface Group extends Totals { key: string }

export interface Day extends Totals { at: number }
export interface Bucket extends Day {
  /** 最后一天的本地零点。 */
  end: number;
  /** 按 Agent 分。费用只含有价格的请求。 */
  harnesses: Record<string, { tokens: number } & Pick<Totals, "requests" | "cost" | "unpriced">>;
}

export interface Report {
  query: Query;
  unit: "hour" | "day" | "week";
  totals: Totals;
  buckets: Bucket[];
  groups: Record<Dimension, { rows: Group[] }>;
  options: Record<Dimension, string[]>;
  first: number;
  last: number;
  days: number;
  previous: Totals;
  history: Day[];
  hours: Totals[];
}

export type ToProcess =
  | { type: "query"; id: number; since: number; refresh?: boolean; revision?: number; days?: Digests }
  | { type: "prices" }
  | { type: "cancel" }
  | { type: "updatePrices" };

export type ToPage =
  | { type: "batch"; id: number; data: string; more?: string[]; plain?: boolean }
  | { type: "blocks"; id: number; blocks: DayBlock[] }
  | { type: "done"; id: number; revision?: number; replaceFrom?: number; days?: Digests; replaceDays?: number[] }
  | { type: "error"; id: number }
  /** at 是上次完整扫描结束的时间。stopped 表示最近一次没有扫完。failed 是没能读取的文件数。 */
  | { type: "scan"; running: boolean; done: number; total: number; failed: number; at?: number; stopped?: true; since?: number }
  | { type: "prices"; updating: boolean; at: number; prices: Prices; failed?: true };
