// 网页和插件进程之间的消息。
import type { Prices } from "./prices.ts";
export const RANGES = ["today", "7d", "30d", "all"] as const;
export type Range = (typeof RANGES)[number];
/** tenon 是在 Tenon 里打开过的会话，outside 是其余直接运行的。 */
export const ORIGINS = ["all", "tenon", "outside"] as const;
export type Origin = (typeof ORIGINS)[number];

export interface Query { range: Range; origin: Origin }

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

export interface Bucket {
  /** 这一段开始的本地时间。 */
  at: number;
  /** 按助手分。费用只含有价格的请求。 */
  harnesses: Record<string, { tokens: number } & Pick<Totals, "requests" | "cost" | "unpriced">>;
}

export interface Report {
  query: Query;
  unit: "hour" | "day" | "week";
  totals: Totals;
  buckets: Bucket[];
  groups: Record<"harness" | "model" | "project" | "host", { rows: Group[]; rest: number }>;
}

export type ToProcess =
  | { type: "query"; id: number; since: number; refresh?: boolean }
  | { type: "prices" }
  | { type: "cancel" }
  | { type: "updatePrices" };

export type ToPage =
  | { type: "batch"; id: number; data: string }
  | { type: "done"; id: number }
  | { type: "error"; id: number }
  /** at 是上次完整扫描结束的时间。stopped 表示最近一次没有扫完。failed 是没能读取的文件数。 */
  | { type: "scan"; running: boolean; done: number; total: number; failed: number; at?: number; stopped?: true }
  | { type: "prices"; updating: boolean; at: number; prices: Prices; failed?: true };
