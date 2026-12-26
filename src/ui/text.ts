// 界面文字。
import type { Origin, Range, Totals } from "../messages.ts";

const zh = {
  requestCount: " 次请求", scanning: "正在读取本机记录", scanningTenon: "正在读取 Tenon 的记录", cancel: "取消", refresh: "重新扫描", updated: "更新于 ",
  cancelled: "扫描没有完成，数字可能偏少。", kept: "这次扫描没有完成，显示的是上次的结果。", failedFiles: "个文件没能读取", tokens: "Token", cost: "费用", metric: "趋势图显示",
  total: "全部 token", requests: "请求", input: "输入", cacheRead: "缓存命中", cacheWrite: "写入缓存", output: "输出", hitRate: "命中率 ",
  estimate: "估算费用", noPrice: "没有价格", partial: "次请求没有价格，未计入",
  costNote: "费用按模型的公开价格估算。助手自己给出费用时用它的数字。使用订阅时并不会按这个金额付费。",
  scope: "{range}，{origin}。费用是估算，不是账单。",
  priceNone: "还没有价格数据。", priceAt: "价格更新于 ", priceUpdate: "更新价格", priceUpdating: "正在更新…", priceFailed: "更新失败，请检查网络后再试。",
  priceSource: "点击后从 models.dev 下载公开价格，不会上传任何内容。",
  overview: "总览", details: "明细", groupBy: "按类别查看", trendHour: "每小时趋势", trendDay: "每日趋势", trendWeek: "每周趋势",
  harness: "助手", model: "模型", project: "项目", unknownModel: "未知模型", noProject: "没有项目",
  rest: "其余 ", restItems: " 项没有列出", empty: "这段时间没有用量", emptyFirst: "还没有用量记录", range: "时间范围", origin: "来源", weekOf: " 起的一周",
  sources: "“在 Tenon 里”指用 Tenon 打开过的对话，其余来自各个助手自己的本机记录。同一次请求只算一次。",
  readingRange: "正在读取「{next}」，下方仍显示「{previous}」的用量。",
  host: "电脑", summary: "已汇总 ", computers: " 台", opening: "正在连接", ready: "正在读取", offline: "离线",
  disabled: "未启用用量插件", outdated: "插件版本过旧", failed: "读取失败",
};
const en: Record<keyof typeof zh, string> = {
  requestCount: " requests", scanning: "Reading records on this computer", scanningTenon: "Reading Tenon's records", cancel: "Cancel", refresh: "Scan again", updated: "Updated ",
  cancelled: "The scan didn't finish, so numbers may be low.", kept: "This scan didn't finish. Showing the previous results.", failedFiles: "files couldn't be read", tokens: "Tokens", cost: "Cost", metric: "Chart shows",
  total: "Total tokens", requests: "Requests", input: "Input", cacheRead: "Cache read", cacheWrite: "Cache write", output: "Output", hitRate: "Hit rate ",
  estimate: "Estimated cost", noPrice: "No price", partial: "requests have no price and aren't included",
  costNote: "Cost is estimated from public model prices, or taken from the assistant when it reports one. With a subscription, this isn't what you pay.",
  scope: "{range}, {origin}. Cost is an estimate, not a bill.",
  priceNone: "No price data yet.", priceAt: "Prices updated ", priceUpdate: "Update prices", priceUpdating: "Updating…", priceFailed: "Couldn't update. Check your connection and try again.",
  priceSource: "Downloads public prices from models.dev when clicked. Nothing is uploaded.",
  overview: "Overview", details: "Breakdown", groupBy: "Group by", trendHour: "Hourly trend", trendDay: "Daily trend", trendWeek: "Weekly trend",
  harness: "Assistant", model: "Model", project: "Project", unknownModel: "Unknown model", noProject: "No project",
  rest: "", restItems: " more not listed", empty: "No usage in this period", emptyFirst: "No usage recorded yet", range: "Time range", origin: "Source", weekOf: " week",
  sources: "“In Tenon” means chats opened with Tenon. The rest comes from each assistant's own records on this computer. Each request is counted once.",
  readingRange: "Loading “{next}”. Still showing usage for “{previous}”.",
  host: "Computer", summary: "Included ", computers: " computers", opening: "Connecting", ready: "Loading", offline: "Offline",
  disabled: "Usage plugin disabled", outdated: "Plugin out of date", failed: "Failed to load",
};
const ranges: Record<"zh" | "en", Record<Range, string>> = {
  zh: { today: "今天", "7d": "7 天", "30d": "30 天", all: "全部" },
  en: { today: "Today", "7d": "7 days", "30d": "30 days", all: "All" },
};
const origins: Record<"zh" | "en", Record<Origin, string>> = {
  zh: { all: "全部来源", tenon: "在 Tenon 里", outside: "Tenon 之外" },
  en: { all: "All sources", tenon: "In Tenon", outside: "Outside Tenon" },
};
const periods: Record<"zh" | "en", Record<Range, string>> = {
  zh: { today: "今天", "7d": "最近 7 天", "30d": "最近 30 天", all: "全部时间" },
  en: { today: "Today", "7d": "Last 7 days", "30d": "Last 30 days", all: "All time" },
};
const included: Record<"zh" | "en", Record<Origin, string>> = {
  zh: { all: "包括在 Tenon 里的用量，和在 Tenon 之外直接使用助手的用量", tenon: "只算在 Tenon 里的用量", outside: "只算在 Tenon 之外直接使用助手的用量" },
  en: { all: "including usage in Tenon and from using assistants directly outside Tenon", tenon: "usage in Tenon only", outside: "only from using assistants directly outside Tenon" },
};
const names: Record<string, string> = { claude: "Claude", codex: "Codex", pi: "Pi", agy: "agy", grok: "Grok" };

const locale = () => window.tenonPanel.environment.locale;
const language = () => locale() === "zh" ? "zh-CN" : "en-US";
export const t = (key: keyof typeof zh) => (locale() === "zh" ? zh : en)[key];
export const rangeName = (range: Range) => ranges[locale()][range];
export const originName = (origin: Origin) => origins[locale()][origin];
export const harnessName = (harness: string) => names[harness] ?? harness;

export const count = (value: number) => value.toLocaleString(language());
/** 合计上方的说明：哪段时间、算了哪些用量，金额只是估算。 */
export const scopeText = ({ range, origin }: { range: Range; origin: Origin }) =>
  t("scope").replace("{range}", periods[locale()][range]).replace("{origin}", included[locale()][origin]);
/** 中文用万和亿，英文用 K、M、B。 */
export const compact = (value: number) => value.toLocaleString(language(), { notation: "compact", maximumFractionDigits: 1 });
export const money = (value: number) => value > 0 && value < 0.01 ? "<$0.01"
  : "$" + value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
type Cost = Pick<Totals, "requests" | "cost" | "unpriced">;
export const costText = ({ cost, unpriced, requests }: Cost) => requests && unpriced === requests ? t("noPrice") : money(cost);
/** 只有一部分请求有价格时，说明金额不完整。 */
export const costNote = ({ unpriced, requests }: Cost) => unpriced && unpriced < requests ? `${count(unpriced)} ${t("partial")}` : "";
export const percent = (value: number) => value.toLocaleString(language(), { style: "percent", maximumFractionDigits: 0 });
export const date = (at: number, options: Intl.DateTimeFormatOptions) => new Date(at).toLocaleString(language(), { hour12: false, ...options });
