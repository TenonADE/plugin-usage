// 模型的公开价格，来自 models.dev（MIT）。只在用户点“更新价格”时下载，平时用快照或缓存。
import type { Row } from "./merge.ts";

const SOURCE = "https://models.dev/api.json";
/** 只取模型厂商自己的报价，转售商的不可比。 */
const PROVIDERS = ["anthropic", "openai", "google", "xai", "deepseek", "moonshotai", "xiaomi", "zai", "minimax", "alibaba", "mistral"];

/** 每百万 token 的美元价格。 */
interface Rate { input: number; output: number; cache_read?: number; cache_write?: number }
interface Price extends Rate { tiers?: (Rate & { tier?: { type?: string; size?: number } })[] }
export type Prices = Record<string, Price>;

export function pick(data: Record<string, { models?: Record<string, { cost?: Price }> }>): Prices {
  const prices: Prices = {};
  for (const provider of PROVIDERS) {
    for (const [id, { cost }] of Object.entries(data[provider]?.models ?? {})) {
      if (typeof cost?.input !== "number" || typeof cost.output !== "number") continue;
      const { input, output, cache_read, cache_write, tiers } = cost;
      prices[id] ??= { input, output, cache_read, cache_write, tiers };
    }
  }
  return prices;
}

export async function download(): Promise<Prices> {
  const response = await fetch(SOURCE, { signal: AbortSignal.timeout?.(60_000), credentials: "omit" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const prices = pick(await response.json() as Parameters<typeof pick>[0]);
  if (!Object.keys(prices).length) throw new Error("No prices found");
  return prices;
}

function find(prices: Prices, model: string) {
  const id = model.toLowerCase().replace(/^.*\//, "").replace(/\[.*\]$/, "");
  if (id === "k3") return prices["kimi-k3"];
  // agy 把思考档位写在模型名后面，Claude 的旧名带日期。
  return prices[id] ?? prices[id.replace(/(-tiered)?-(minimal|low|medium|high|xhigh)$/, "")] ?? prices[id.replace(/-\d{8}$/, "")];
}

/** 按每次请求估算，不知道价格时返回 undefined。 */
export function pricer(prices: Prices) {
  const known = new Map<string, Price | undefined>();
  return ({ model, input, cacheRead, cacheWrite, cacheWriteLong, output, calls, cost }: Row) => {
    if (cost !== null) return cost;
    if (model === null) return;
    if (!known.has(model)) known.set(model, find(prices, model));
    const price = known.get(model);
    if (!price) return;
    // 上下文超过一定长度时整次请求按更高的一档计。合计了多次请求时不知道每次多长，按基础档。
    const size = input + cacheRead + cacheWrite;
    const tier = calls > 1 ? undefined : price.tiers?.filter(({ tier }) => tier?.type === "context" && size > (tier.size ?? Infinity))
      .sort((a, b) => b.tier!.size! - a.tier!.size!)[0];
    const rate: Rate = tier ?? price;
    const read = rate.cache_read ?? rate.input;
    const write = rate.cache_write ?? rate.input;
    // Anthropic 公布的规则：保留 1 小时的缓存写入按输入价的 2 倍计。
    return (input * rate.input + cacheRead * read + (cacheWrite - cacheWriteLong) * write + cacheWriteLong * rate.input * 2 + output * rate.output) / 1e6;
  };
}
