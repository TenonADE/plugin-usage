import type { Bucket, Metric, Origin, Range, Report, Totals } from "../messages.ts";
import { hitRate, tokensOf } from "../report.ts";

export const zh = () => window.tenonPanel.environment.locale === "zh";
export const tr = (cn: string, en: string) => zh() ? cn : en;
const labels = {
  usage: ["用量统计", "Usage"], details: ["用量明细", "Usage details"], back: ["返回", "Back"],
  overview: ["返回总览", "Back to overview"], allDetails: ["查看完整明细", "View full breakdown"],
  breakdown: ["明细", "Breakdown"], group: ["用量分组", "Group by"], metric: ["趋势指标", "Metric"],
  today: ["今天", "Today"], "7d": ["7 天", "7 days"], "30d": ["30 天", "30 days"],
  "90d": ["90 天", "90 days"], "1y": ["1 年", "1 year"], all: ["全部", "All"], custom: ["自选日期", "Custom dates"],
  date: ["日期范围", "Date range"], more: ["更多", "More"], apply: ["应用", "Apply"],
  host: ["电脑", "Computer"], harness: ["Agent", "Agent"], project: ["项目", "Project"], model: ["模型", "Model"],
  kind: ["类型", "Type"], origin: ["来源", "Source"], allHosts: ["全部电脑", "All computers"],
  allHarnesses: ["全部 Agent", "All agents"], allProjects: ["全部项目", "All projects"], allModels: ["全部模型", "All models"],
  allOrigins: ["全部来源", "All sources"], tenon: ["在 Tenon 里", "In Tenon"], outside: ["Tenon 之外", "Outside Tenon"],
  filters: ["筛选用量", "Filters"], clear: ["清除筛选", "Clear filters"],
  unknownModel: ["未知模型", "Unknown model"], noProject: ["无项目", "No project"],
  tokens: ["Token", "Tokens"], cost: ["费用", "Cost"], requests: ["请求数", "Requests"], estimate: ["估算费用", "Estimated cost"],
  total: ["合计", "Total"], input: ["输入", "Input"], cacheRead: ["缓存命中", "Cache read"],
  cacheWrite: ["写入缓存", "Cache write"], output: ["输出", "Output"], hit: ["命中率", "Hit rate"],
  rate: ["缓存命中率", "Cache hit rate"], week: ["近 7 天", "Last 7 days"], month: ["近 30 天", "Last 30 days"],
  formula: ["命中率 = 缓存命中 ÷（缓存命中 + 写入缓存 + 输入）", "Hit rate = cache read ÷ (cache read + cache write + input)"],
  noInput: ["当天没有可统计的输入", "No input recorded that day"], noData: ["暂无数据", "No data"],
  share: ["占比", "Share"], noPrice: ["没有价格", "No price"], empty: ["这段时间没有用量", "No usage in this period"],
  priceUpdate: ["更新价格", "Update prices"], priceUpdating: ["正在更新…", "Updating…"],
  priceFailed: ["更新价格失败，保留原价格", "Update failed. Previous prices retained."],
  priceSource: ["点击后从 models.dev 下载公开价格，不会上传任何内容。", "Downloads prices from models.dev when clicked. Nothing is uploaded."],
  costNote: ["费用按公开价或 Agent 报告估算（USD）", "Estimated in USD using public or reported prices"],
  sources: ["“在 Tenon 里”指用 Tenon 打开过的对话，其余来自各 Agent 自己的本机记录。同一次请求只算一次。", "In Tenon includes chats opened in Tenon. The rest are from local agent logs. Each request is counted once."],
  notes: ["统计说明", "How usage is calculated"], refresh: ["立即刷新", "Refresh now"], interval: ["刷新频率", "Auto-refresh"],
  off: ["不刷新", "Off"], cancel: ["取消", "Cancel"], close: ["关闭", "Close"],
  scanning: ["正在扫描", "Scanning"], ready: ["正在读取", "Loading"], opening: ["正在连接", "Connecting"],
  offline: ["离线", "Offline"], disabled: ["未启用用量插件", "Usage plugin disabled"],
  outdated: ["插件版本过旧", "Plugin out of date"], failed: ["读取失败", "Failed to load"],
  kept: ["扫描未完成，显示上次结果", "Scan incomplete. Showing previous results."],
  stopped: ["扫描未完成，数字可能偏少", "Scan incomplete. Some records may be missing."],
  hour: ["小时", "hour"], day: ["天", "day"], weekUnit: ["周", "week"],
  daily: ["日均", "Daily avg."], weekly: ["周均", "Weekly avg."], hourly: ["时均", "Hourly avg."],
  peak: ["峰值", "Peak"], calendar: ["活跃日历", "Activity"], hours: ["活跃时段", "Time of day"],
  dayView: ["按天查看", "View days"], hourView: ["按小时查看", "View hours"],
} as const;

export const t = (key: keyof typeof labels) => labels[key][zh() ? 0 : 1];
export const originName = (origin: Origin) => t(origin === "all" ? "allOrigins" : origin);
export const rangeName = (range: Range) => t(range);
export const refreshName = (seconds: number) => seconds ? tr(seconds + " 秒", seconds + "s") : t("off");
export const harnessName = (key: string) => new Map([["claude", "Claude"], ["codex", "Codex"], ["pi", "Pi"], ["agy", "agy"], ["grok", "Grok"], ["cursor", "Cursor"]]).get(key) ?? key;
export const count = (n: number) => Math.round(n).toLocaleString("en-US");
export const round = (n: number, digits = 1) => Number(n.toFixed(digits)).toLocaleString("en-US", { maximumFractionDigits: digits });
export function compact(n: number) {
  if (n < 999.5) return count(n);
  const level = n >= 999_950_000 ? 3 : n >= 999_950 ? 2 : 1;
  const scaled = n / 1000 ** level;
  return round(scaled, scaled < 10 ? 2 : 1) + ["", "K", "M", "B"][level];
}
export const percent = (n?: number) => n === undefined ? "—" : n > 0 && n < .001 ? "<0.1%" : round(n * 100) + "%";
export const money = (n: number) => n > 0 && n < .01 ? "<$0.01" : "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
type Cost = Pick<Totals, "cost" | "unpriced" | "requests">;
export const unpriced = (v: Cost) => v.requests > 0 && v.unpriced === v.requests;
export const costText = (v: Cost) => unpriced(v) ? t("noPrice") : money(v.cost);
export const costNote = (v: Cost) => v.unpriced ? tr(count(v.unpriced) + " 次请求没有价格，未计入", count(v.unpriced) + (v.unpriced === 1 ? " unpriced request excluded" : " unpriced requests excluded")) : "";
export type Field = Metric | "input" | "cacheRead" | "cacheWrite" | "output" | "hit";
export const value = (v: Totals, field: Field) => field === "tokens" ? tokensOf(v) : field === "hit" ? hitRate(v) ?? 0 : v[field];
export const display = (v: Totals, field: Field) => field === "cost" ? costText(v) : field === "hit" ? percent(hitRate(v))
  : field === "requests" ? count(v.requests) : compact(value(v, field));
/** 带单位的数量，英文按单复数写。 */
export const units = (n: number, unit: "hour" | "day" | "weekUnit") => n + " " + t(unit) + tr("", n === 1 ? "" : "s");
export const requestCount = (v: Cost) => count(v.requests) + tr(" 次请求", v.requests === 1 ? " request" : " requests");
export const date = (at: number, options: Intl.DateTimeFormatOptions) =>
  new Date(at).toLocaleString(tr("zh-CN", "en-US"), { hourCycle: "h23", ...options });
export const day = (at: number) => date(at, { month: "short", day: "numeric" });
export const short = (at: number) => date(at, { month: "numeric", day: "numeric" });
export const weekday = (at: number) => date(at, { weekday: "short" });
export const pad = (n: number) => String(n).padStart(2, "0");
export const hourSpan = (h: number) => pad(h) + ":00 – " + pad(h + 1) + ":00";
export function rangeLabel(first: number, last: number) {
  if (first === last) return date(first, { year: "numeric", month: "short", day: "numeric" });
  const full = new Date(first).getFullYear() !== new Date(last).getFullYear();
  const label = (at: number) => full ? date(at, { year: "numeric", month: "numeric", day: "numeric" }) : day(at);
  return label(first) + " – " + label(last);
}
export function bucketLabel(b: Bucket, unit: Report["unit"]) {
  if (unit === "week") return rangeLabel(b.at, b.end);
  if (unit === "day") return day(b.at) + " " + weekday(b.at);
  return date(b.at, { hour: "2-digit", minute: "2-digit" }) + " – " + date(b.at + 3_600_000, { hour: "2-digit", minute: "2-digit" });
}
