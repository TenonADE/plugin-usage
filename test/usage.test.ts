// 记录都是自己编的，结构与真实记录一致。
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { gunzipSync, zstdCompressSync } from "node:zlib";
import type { UsageRecord } from "@tenonade/protocol";
import { decodePluginManifest } from "@tenonade/protocol/plugin-manifest";
import { decodePluginRpc } from "@tenonade/protocol/plugin-rpc";
import type { Query, ToPage, ToProcess } from "../src/messages.ts";
import snapshot from "../src/prices.json" with { type: "json" };
import { pick, pricer } from "../src/prices.ts";
import { historyStart, hitRate, midnight, since, summarize, sum, tokensOf } from "../src/report.ts";
import { Scanner } from "../src/scanner.ts";
import { Store } from "../src/store.ts";
import { merge, type Row } from "../src/merge.ts";
import { Sources } from "../src/ui/sources.ts";
import { compact } from "../src/ui/text.ts";
import { sortRows } from "../src/ui/breakdown.ts";
import { summary } from "../src/ui/summary.ts";
import { batches } from "../src/batches.ts";

process.env.TZ = "Asia/Kolkata";
const DIRECTORIES = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "PI_CODING_AGENT_DIR", "ANTIGRAVITY_HOME", "GROK_HOME"];
const homes: string[] = [];
const children: ChildProcess[] = [];
after(() => {
  children.forEach(child => child.kill());
  homes.forEach(home => rmSync(home, { recursive: true, force: true }));
});

/** 每条用例用自己的主目录，不会读到本机真实记录。 */
function setup() {
  const home = mkdtempSync(join(tmpdir(), "tn-usage-"));
  homes.push(home);
  process.env.HOME = home;
  for (const name of DIRECTORIES) delete process.env[name];
  const put = (path: string, content: string | Buffer) => {
    const file = join(home, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
    return file;
  };
  return { home, put, store: new Store(join(home, "usage.db")) };
}

const lines = (...rows: unknown[]) => rows.map(row => typeof row === "string" ? row : JSON.stringify(row)).join("\n") + "\n";
const at = (second: number) => new Date(Date.UTC(2026, 11, 20, 8, 0, second)).toISOString();
const stamp = (second: number) => Date.parse(at(second));
const scan = async (store: Store, records: UsageRecord[] = []) => {
  const scanner = new Scanner(store, async () => ({ type: "UsageRequestPage", requests: records }), () => {});
  await scanner.run();
  return scanner.status;
};
const rows = (store: Store) => [...merge(new Map([["A", [...store.rows(0)]]]), 0)].sort((a, b) => a.at - b.at);
const brief = (store: Store) => rows(store).map(({ harness, session, model, project, input, cacheRead, cacheWrite, output, calls, cost, tenon }) =>
  [harness, session, model, project, input, cacheRead, cacheWrite, output, calls, cost, tenon]);

const claude = (id: string, second: number, output: number, session = "c1") => ({
  type: "assistant", requestId: id, sessionId: session, cwd: "/work", timestamp: at(second),
  message: { id: "m" + id, model: "claude-demo", usage: { input_tokens: 2, cache_read_input_tokens: 10, cache_creation_input_tokens: 5, cache_creation: { ephemeral_1h_input_tokens: 4 }, output_tokens: output } },
});
const record = (harness: string, nativeSessionId: string, second: number, extra: Partial<UsageRecord> = {}): UsageRecord => ({
  sessionId: "s", runtimeId: `d:${harness}:default`, runId: "run", projectId: "p", nativeSessionId, projectPath: "/tenon-project",
  request: { at: stamp(second), model: "claude-demo", inputTokens: 1, outputTokens: 1 }, ...extra,
} as UsageRecord);

test("清单按需启动，只贡献页面和用量查询，不注入内容", () => {
  const manifest = decodePluginManifest(JSON.parse(readFileSync("tenon-plugin.json", "utf8")));
  assert.equal(manifest.activation, "onDemand");
  assert.deepEqual(Object.keys(manifest.contributes), ["usageHistory", "pages"]);
});

test("Claude：一次回复分几行写只算一次，续接时抄来的请求不重复计", async () => {
  const { put, store } = setup();
  put(".claude/projects/-work/c1.jsonl", lines(claude("r1", 1, 1), claude("r1", 2, 30), "坏行 \"usage\"",
    { type: "assistant", timestamp: at(3), message: { id: "x", model: "<synthetic>", usage: { input_tokens: 0 } } }));
  put(".claude/projects/-work/c2.jsonl", lines(claude("r1", 1, 30, "c2"), claude("r2", 5, 7, "c2")));
  put(".claude/projects/-work/c1/subagents/model-calls/calls.jsonl.record", lines(
    { type: "attachment", sessionId: "c1", timestamp: at(8), attachment: { type: "model_call", sent: { model: "claude-small" } } },
    { type: "attachment", sessionId: "c1", timestamp: at(9), attachment: { type: "model_call", came: { requestId: "r3", usage: { input_tokens: 9, output_tokens: 1 } } } }));
  assert.equal((await scan(store)).failed, 0);
  assert.deepEqual(rows(store).map(({ model, input, cacheRead, cacheWrite, cacheWriteLong, output }) => [model, input, cacheRead, cacheWrite, cacheWriteLong, output]),
    [["claude-demo", 2, 10, 5, 4, 30], ["claude-demo", 2, 10, 5, 4, 7], ["claude-small", 9, 0, 0, 0, 1]]);
});

test("Codex：新旧两种用量记录和压缩文件都能读，分叉和子 agent 抄来的不重复计", async () => {
  const { put, store } = setup();
  const usage = (input: number, cached: number) => ({ input_tokens: input, cached_input_tokens: cached, output_tokens: 7 });
  const meta = (id: string, extra: object = {}) => ({ type: "session_meta", ordinal: 0, timestamp: at(0), payload: { id, session_id: id, cwd: "/work", ...extra } });
  const context = { type: "turn_context", ordinal: 1, timestamp: at(0), payload: { model: "gpt-demo" } };
  const count = (second: number, total: number) => ({ type: "event_msg", timestamp: at(second), payload: { type: "token_count", info: { total_token_usage: { total_tokens: total }, last_token_usage: usage(100, 60) } } });
  const response = (ordinal: number, second: number, id: string) => ({ type: "token_usage_record", ordinal, timestamp: at(second), payload: { response_id: id, model: "gpt-demo", usage: usage(50, 20) } });
  // 旧版只有累计数，更新额度时会重复上一次。
  put(".codex/archived_sessions/rollout-old.jsonl.zst", zstdCompressSync(lines(meta("old"), context, count(1, 107), count(2, 107), count(3, 214))));
  // 新版两种都写，只取按次的。
  put(".codex/sessions/2026/new.jsonl", lines(meta("new"), context, response(2, 11, "a"), count(11, 57), response(3, 12, "b"), count(12, 114)));
  put(".codex/sessions/2026/fork.jsonl", lines(meta("fork"), response(1, 11, "a"), response(2, 13, "c")));
  put(".codex/sessions/2026/child.jsonl", lines(meta("child", { session_id: "new", parent_thread_id: "new", subagent_history_start_ordinal: 5 }), response(2, 9, "copied"), response(6, 14, "d")));
  await scan(store, [record("codex", "new", 11)]);
  assert.deepEqual(brief(store).map(([, session, model, project, input, cacheRead, , output, , , tenon]) => [session, model, project, input, cacheRead, output, tenon]), [
    ["old", "gpt-demo", "/work", 40, 60, 7, 0], ["old", "gpt-demo", "/work", 40, 60, 7, 0],
    // 同一次请求在分叉里也有，记在先读到的那个会话上。
    ...rows(store).slice(2, 3).map(({ session, project, tenon }) => [session, "gpt-demo", project, 30, 20, 7, tenon]),
    ["new", "gpt-demo", "/tenon-project", 30, 20, 7, 1], ["fork", "gpt-demo", "/work", 30, 20, 7, 0],
    // 子 agent 跟着主会话算在 Tenon 里。
    ["child", "gpt-demo", "/tenon-project", 30, 20, 7, 1],
  ]);
});

test("Pi：费用是 0 表示没有配置价格，不当作免费", async () => {
  const { put, store } = setup();
  const message = (id: string, second: number, total: number) => ({ type: "message", id, timestamp: at(second),
    message: { role: "assistant", model: "pi-demo", usage: { input: 5, output: 6, cacheRead: 7, cacheWrite: 1, cost: { total } } } });
  const file = lines({ type: "session", id: "p1", cwd: "/work" }, message("a", 1, 0), message("b", 2, 0.25));
  put(".pi/agent/sessions/--work--/x_p1.jsonl", file);
  put(".pi/agent/sessions/--work--/y_p2.jsonl", file.replace("\"p1\"", "\"p2\""));
  await scan(store);
  assert.deepEqual(rows(store).map(({ harness, input, cacheRead, cacheWrite, output, cost, project }) => [harness, input, cacheRead, cacheWrite, output, cost, project]),
    [["pi", 5, 7, 1, 6, null, "/work"], ["pi", 5, 7, 1, 6, 0.25, "/work"]]);
});

test("agy：项目从会话列表取，不在它的目录里留下文件，没有 token 的步骤不计", async () => {
  const { home, put, store } = setup();
  const base = ".gemini/antigravity-cli/";
  const step = { step_index: 1, type: "PLANNER_RESPONSE", created_at: at(1), model: "gemini-demo-high", input_tokens: 20, cache_read_tokens: 3, output_tokens: 4 };
  put(base + "brain/g1/.system_generated/logs/transcript.jsonl", lines(step, { step_index: 2, type: "PLANNER_RESPONSE", created_at: at(2) }));
  put(base + "brain/g2/.system_generated/logs/transcript.jsonl", lines(step));
  const db = new DatabaseSync(join(home, base, "conversation_summaries.db"));
  db.exec("CREATE TABLE conversation_summaries (conversation_id TEXT, workspace_uris TEXT, parent_conversation_id TEXT)");
  for (const id of ["g1", "g2"]) db.prepare("INSERT INTO conversation_summaries VALUES (?, ?, NULL)").run(id, JSON.stringify(["file:///work"]));
  db.close();
  await scan(store);
  assert.deepEqual(rows(store).map(({ model, project, input, cacheRead, output }) => [model, project, input, cacheRead, output]), [["gemini-demo-high", "/work", 20, 3, 4]]);
  assert.deepEqual(readdirSync(join(home, base)).sort(), ["brain", "conversation_summaries.db"]);
});

test("Grok：按轮次合计，用它自己给的费用", async () => {
  const { put, store } = setup();
  const usage = { modelCalls: 3, inputTokens: 100, cachedReadTokens: 80, outputTokens: 9, totalTokens: 109, costUsdTicks: 5e9 };
  put(".grok/sessions/%2Fwork/x1/usage.json", JSON.stringify({ sessionId: "x1", turns: [{ endedAt: at(1), modelUsage: { "grok-demo": usage } }] }));
  put(".grok/sessions/%2Fwork/x1/summary.json", JSON.stringify({ info: { cwd: "/work" } }));
  await scan(store);
  assert.deepEqual(brief(store), [["grok", "x1", "grok-demo", "/work", 20, 80, 0, 9, 3, 0.5, 0]]);
});

test("Tenon 的记录：本机有原始记录时不再计，没有时才用", async () => {
  const { put, store } = setup();
  put(".claude/projects/-work/c1.jsonl", lines(claude("r1", 1, 30)));
  const records = [record("claude", "c1", 1), record("claude", "far", 5), { ...record("claude", "none", 6), nativeSessionId: undefined }] as UsageRecord[];
  await scan(store, records);
  const expected = [["claude", "c1", "claude-demo", "/tenon-project", 2, 10, 5, 30, 1, null, 1], ["claude", "far", "claude-demo", "/tenon-project", 1, 0, 0, 1, 1, null, 1]];
  assert.deepEqual(brief(store), expected);
  await scan(store, records);
  assert.deepEqual(brief(store), expected);
});

test("Tenon 的记录：同一会话里本机还没读到的请求要补上，读到后不重复", async () => {
  const { put, store } = setup();
  const row = (id: string, second: number, input: number) => {
    const line = claude(id, second, 30);
    line.message.usage.input_tokens = input;
    return line;
  };
  const tenon = (second: number, inputTokens: number) => record("claude", "c1", second,
    // 输出量和模型两边不一定都有。
    { runId: "run" + second, request: { at: stamp(second), inputTokens, cacheReadTokens: 10, cacheWriteTokens: 5 } });
  // 第一条比本机记录早，第二条略晚，都是同一次请求。第三条只有 Tenon 有。
  const records = [tenon(1, 2), tenon(26, 3), tenon(40, 4)];
  const file = put(".claude/projects/-work/c1.jsonl", lines(row("r1", 3, 2), row("r2", 20, 3)));
  await scan(store, records);
  assert.deepEqual(rows(store).map(({ at, input, tenon }) => [at, input, tenon]), [[stamp(3), 2, 1], [stamp(20), 3, 1], [stamp(40), 4, 1]]);
  appendFileSync(file, lines(row("r3", 41, 4)));
  await scan(store, records);
  assert.deepEqual(rows(store).map(({ at, input }) => [at, input]), [[stamp(3), 2], [stamp(20), 3], [stamp(41), 4]]);
});

test("Tenon 的记录：早于本机已读到的时间却对不上时不计，子 agent 的进度也算", async () => {
  const { put, store } = setup();
  const usage = (second: number, id: string) => ({ type: "token_usage_record", ordinal: 9, timestamp: at(second), payload: { response_id: id, model: "gpt-demo", usage: { input_tokens: 50, output_tokens: 7 } } });
  put(".codex/sessions/main.jsonl", lines({ type: "session_meta", payload: { id: "main", session_id: "main" } }, usage(1, "a")));
  put(".codex/sessions/child.jsonl", lines({ type: "session_meta", payload: { id: "child", session_id: "main", parent_thread_id: "main" } }, usage(30, "b")));
  await scan(store, [record("codex", "main", 20), record("codex", "main", 31, { runId: "x" }), record("codex", "main", 50, { runId: "y" })]);
  assert.deepEqual(rows(store).map(({ at }) => at), [stamp(1), stamp(30), stamp(50)]);
});

test("Tenon 的记录：别的会话里 token 数相同的请求不算同一次", async () => {
  const { put, store } = setup();
  put(".claude/projects/-work/c1.jsonl", lines(claude("r1", 1, 30)));
  await scan(store, [record("claude", "remote", 2, { request: { at: stamp(2), inputTokens: 2, cacheReadTokens: 10, cacheWriteTokens: 5 } })]);
  assert.equal(rows(store).length, 2);
});

test("只重读变过的文件，原文件清理后结果还在", async () => {
  const { put, store } = setup();
  const first = put(".claude/projects/-work/c1.jsonl", lines(claude("r1", 1, 30)));
  put(".claude/projects/-work/c2.jsonl", lines(claude("r2", 2, 7, "c2")));
  assert.equal((await scan(store)).total, 2);
  assert.equal((await scan(store)).total, 0);
  appendFileSync(first, lines(claude("r3", 3, 1)));
  assert.equal((await scan(store)).total, 1);
  rmSync(first);
  await scan(store);
  assert.equal(rows(store).length, 3);
});

test("取消后已读完的有效，下次接着读", async () => {
  const { put, store } = setup();
  for (let index = 0; index < 5; index++) put(`.claude/projects/-work/c${index}.jsonl`, lines(claude("r" + index, index, 1, "c" + index)));
  const save = store.saveFile.bind(store);
  const scanner = new Scanner(store, async () => ({ type: "UsageRequestPage", requests: [] }), () => {});
  store.saveFile = (...args) => { save(...args); scanner.cancel(); };
  await scanner.run();
  assert.deepEqual([rows(store).length, scanner.status.running, scanner.status.at], [1, false, undefined]);
  store.saveFile = save;
  await scanner.run();
  assert.deepEqual([rows(store).length, scanner.status.total], [5, 4]);
});

test("重新扫描时取消或出错，仍是上一次的完整结果，之后能读全", async () => {
  const { put, store } = setup();
  put(".claude/projects/-work/c1.jsonl", lines(claude("r1", 1, 30)));
  await scan(store);
  const before = brief(store);
  for (const index of [2, 3]) put(`.claude/projects/-work/c${index}.jsonl`, lines(claude("r" + index, index, 1, "c" + index)));
  const page = { type: "UsageRequestPage", requests: [record("claude", "far", 5)] };
  let fail = false;
  const scanner: Scanner = new Scanner(store, async () => {
    if (fail) throw new Error("offline");
    return page;
  }, ({ done }) => { if (cancel && done) scanner.cancel(); });
  let cancel = true;
  const { at } = scanner.status;
  // 每读完一个文件都会取时间，跳着走就会逐个报告进度。
  const { now } = Date;
  let clock = now();
  Date.now = () => clock += 1000;
  try {
    await scanner.run();
  } finally {
    Date.now = now;
  }
  assert.deepEqual([scanner.status.done, scanner.status.stopped, scanner.status.at], [1, true, at]);
  assert.deepEqual(brief(store), before);
  cancel = false;
  fail = true;
  await assert.rejects(scanner.run());
  assert.deepEqual([scanner.status.running, scanner.status.stopped, brief(store)], [false, true, before]);
  fail = false;
  await scanner.run();
  assert.deepEqual([rows(store).length, scanner.status.stopped], [4, undefined]);
});

const row = (fields: Partial<Row> = {}): Row => ({
  key: "request", native: 1, host: "A", harness: "claude", session: "s", root: null, at: stamp(0), model: "claude-demo", project: "/work",
  input: 1e6, cacheRead: 0, cacheWrite: 0, cacheWriteLong: 0, output: 0, calls: 1, cost: null, tenon: 0, ...fields,
});

test("价格：缓存、分档、名称后缀，不知道价格时不当作 0", () => {
  const prices = pick({
    anthropic: { models: { "claude-demo": { cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 } }, "claude-bare": {} } },
    google: { models: { "gemini-demo": { cost: { input: 1, output: 2, tiers: [{ tier: { type: "context", size: 200_000 }, input: 4, output: 8 }] } } } },
    reseller: { models: { "only-resold": { cost: { input: 9, output: 9 } } } },
  });
  const price = pricer(prices);
  assert.equal(price(row({ output: 1e6 })), 18);
  assert.equal(price(row({ input: 0, cacheRead: 1e6, cacheWrite: 2e6, cacheWriteLong: 1e6 })), 0.3 + 3.75 + 6);
  assert.equal(price(row({ model: "claude-demo-20261201[1m]" })), 3);
  assert.equal(price(row({ model: "google/gemini-demo-high", input: 1e5 })), 0.1);
  assert.equal(price(row({ model: "gemini-demo" })), 4);
  // 几次请求的合计不能当成一次长请求。
  assert.equal(price(row({ model: "gemini-demo", calls: 9 })), 1);
  for (const model of ["only-resold", "claude-bare", "unknown", null]) assert.equal(price(row({ model })), undefined);
  assert.equal(price(row({ model: "unknown", cost: 0.5 })), 0.5);
});

test("快照：小米官方报价可用，不猜测审核模型和空模型的费用", () => {
  const price = pricer(snapshot.prices);
  for (const model of ["mimo-v2.6-pro", "mimo-v2.6-flash"]) assert.ok(price(row({ model }))! > 0);
  for (const model of ["codex-auto-review", "", null]) assert.equal(price(row({ model })), undefined);
});

test("汇总：按本地日期分天，没有价格的单独计数，来源可筛选", () => {
  const now = new Date(2026, 11, 20, 12).getTime();
  const query: Query = { range: "7d", origin: "all" };
  const late = new Date(2026, 11, 19, 23, 59).getTime(), early = new Date(2026, 11, 20, 0, 1).getTime();
  const all = [row({ at: late, tenon: 1 }), row({ at: early, model: "x", project: null, harness: "grok", calls: 3 })];
  const price = ({ model }: Row) => model === "x" ? undefined : 2;
  assert.equal(since(query, now), new Date(2026, 11, 14).getTime());
  const report = summarize(query, all, price, now);
  assert.deepEqual([report.unit, report.buckets.length], ["day", 7]);
  assert.deepEqual(report.buckets.slice(-2).map(({ harnesses }) => harnesses), [
    { claude: { tokens: 1e6, requests: 1, cost: 2, unpriced: 0 } }, { grok: { tokens: 1e6, requests: 3, cost: 0, unpriced: 3 } }]);
  assert.deepEqual([report.totals.requests, report.totals.cost, report.totals.unpriced], [4, 2, 3]);
  assert.deepEqual(report.groups.project.rows.map(({ key }) => key).sort(), ["", "/work"]);
  assert.equal(summarize({ range: "7d", origin: "tenon" }, all, price, now).totals.requests, 1);
  assert.equal(summarize({ range: "7d", origin: "outside" }, all, price, now).totals.requests, 3);
  assert.deepEqual([summarize({ range: "today", origin: "all" }, [], price, now).buckets.length, summarize({ range: "all", origin: "all" }, [row({ at: now - 200 * 86_400_000 })], price, now).unit], [24, "week"]);
});

const snapshotAt = Date.parse(snapshot.at);
const k3 = snapshot.prices["kimi-k3"].input;
test("页面：从未更新也能离线估算 k3 费用", () => checkPage(undefined, snapshotAt, k3));
test("页面：下载的价格比快照旧，使用快照", () => checkPage(snapshotAt - 1, snapshotAt, k3));
test("页面：下载的价格比快照新，使用下载的", () => checkPage(snapshotAt + 1, snapshotAt + 1, 99));

async function checkPage(cachedAt: number | undefined, expectedAt: number, cost: number) {
  const { home, put, store } = setup();
  if (cachedAt) {
    store.set("pricesAt", String(cachedAt));
    store.set("prices", JSON.stringify({ "kimi-k3": { input: 99, output: 1 } }));
  }
  store.close();
  put(".pi/agent/sessions/x_p1.jsonl", lines({ type: "message", id: "m", timestamp: new Date().toISOString(),
    message: { model: "k3", usage: { input: 1e6 } } }));
  // 联网会直接失败并写进日志。
  const child = spawn(process.execPath, ["--import", "data:text/javascript,globalThis.fetch=()=>{throw new Error('network')}", resolve("src/main.ts")],
    { cwd: home, env: { PATH: process.env.PATH, HOME: home }, stdio: ["pipe", "pipe", "inherit"] });
  children.push(child);
  const write = (frame: object) => child.stdin.write(JSON.stringify(decodePluginRpc({ jsonrpc: "2.0", ...frame })) + "\n");
  const received: ToPage[] = [];
  const logs: string[] = [];
  let wake = () => {};
  createInterface({ input: child.stdout }).on("line", line => {
    const message = decodePluginRpc(JSON.parse(line));
    if (!("method" in message)) return;
    if (message.method === "log") logs.push(message.params.message);
    if (message.method === "host.panelMessage") {
      received.push(message.params.payload as object as ToPage);
      write({ id: message.id, result: null });
    } else if (message.method === "host.request") write({ id: message.id, result: { type: "UsageRequestPage", requests: [] } });
    wake();
  });
  const until = async <T extends ToPage>(match: (message: ToPage) => message is T) => {
    for (;;) {
      const found = received.find(match);
      if (found) return received.splice(0, received.indexOf(found) + 1).at(-1) as T;
      await new Promise<void>(done => { wake = done; });
    }
  };
  const send = (payload: ToProcess) => write({ method: "panel.message", params: { streamId: "p", payload } });
  write({ id: 1, method: "initialize", params: { api: 1, dataDir: home } });
  write({ id: 2, method: "panel.open", params: { streamId: "p", viewId: "usage", context: { locale: "zh" } } });
  send({ type: "prices" });
  const prices = await until((message): message is Extract<ToPage, { type: "prices" }> => message.type === "prices");
  assert.equal(prices.at, expectedAt);
  const sources = new Sources(async message => { send(message); }, () => {});
  sources.sync([{ id: "A", channel: 1, name: "A", status: "ready", icon: "" }], 0);
  const done = () => until((m): m is Extract<ToPage, { type: "done" }> => m.type === "done");
  await sources.receive(await done(), 1);
  assert.equal(sources.snapshots().size, 0);
  await sources.receive(await until((m): m is Extract<ToPage, { type: "batch" }> => m.type === "batch"), 1);
  await sources.receive(await done(), 1);
  const report = summarize({ range: "7d", origin: "all" }, merge(sources.snapshots(), 0), pricer(prices.prices), Date.now());
  assert.deepEqual([report.totals.requests, report.totals.unpriced, report.totals.cost], [1, 0, cost]);
  // 刚才没有 days 的查询走旧版全量；手机带日期摘要后只发变化。
  send({ type: "query", id: 3, since: 0, days: {} });
  const response = await until((m): m is Extract<ToPage, { type: "blocks" }> => m.type === "blocks");
  assert.equal(response.blocks.length, 1);
  const { days, revision } = await done();
  assert.ok(days?.[response.blocks[0]!.day]);
  send({ type: "query", id: 4, since: 0, days });
  const same = await until((m): m is Extract<ToPage, { type: "blocks" | "batch" | "done" }> => m.type !== "scan" && "id" in m && m.id === 4);
  assert.deepEqual(same, { type: "done", id: 4, days, revision });
  send({ type: "query", id: 5, since: 0, days, revision });
  assert.deepEqual(await done(), { type: "done", id: 5, revision });
  assert.deepEqual(logs, []);
  send({ type: "updatePrices" });
  await until((message): message is Extract<ToPage, { type: "prices" }> => message.type === "prices" && !!message.failed);
  assert.deepEqual(logs, ["network"]);
  const exited = new Promise(done => child.once("exit", done));
  child.stdin.end();
  await exited;
}

test("委派：A 有补录、B 有原生请求，计入 B，项目归 A，单独勾选任一台也可查看", () => {
  const a = setup().store, b = setup().store;
  a.saveTenon([record("claude", "s", 35, { request: { at: stamp(35), inputTokens: 123 } })]);
  b.saveFile("b", "1", [{ key: "native", harness: "claude", session: "s", at: stamp(1), input: 123,
    cacheRead: 0, cacheWrite: 0, cacheWriteLong: 0, output: 7, calls: 1, cost: 0.2, project: "/remote" }]);
  const both = new Map([["A", [...a.rows(0)]], ["B", [...b.rows(0)]]]);
  const all = [...merge(both, 0)];
  assert.deepEqual(all.map(r => [r.host, r.tenon, r.project, r.cost]), [["B", 1, "/tenon-project", 0.2]]);
  assert.equal([...merge(both, stamp(10))].length, 0);
  both.delete("A");
  assert.equal([...merge(both, 0)][0]?.project, "/remote");
  assert.equal([...merge(new Map([["A", [...a.rows(0)]]]), 0)][0]?.host, "A");
  a.close();
  b.close();
});

test("镜像：原生历史与子 Agent 不重复。移交后相同会话的新请求仍计入", () => {
  const first = row({ key: "r1", at: stamp(1) });
  const child = row({ key: "child", session: "sub", root: "s", at: stamp(2) });
  const copy = row({ native: 0, tenon: 1, key: "tenon", at: stamp(3), project: "/A" });
  const next = row({ key: "r2", at: stamp(4) });
  assert.equal([...merge(new Map([["A", [copy]], ["B", [{ ...copy, key: "other-run" }]]]), 0)].length, 1);
  const sources = new Map([["A", [first, copy]], ["B", [first, child, next, copy]]]);
  assert.deepEqual([...merge(sources, 0)].map(r => [r.key, r.host, r.project]),
    [["r1", "A", "/A"], ["child", "B", "/A"], ["r2", "B", "/A"]]);
});

test("切换勾选、重连和切换范围都丢弃迟到批次，断线清空，慢机不挡已完成的机器", async () => {
  const sources = new Sources(async () => {}, () => {});
  const a = { id: "A", name: "A", icon: "", channel: 1, status: "ready" as const };
  const b = { ...a, id: "B", channel: 2 };
  const data = [...batches([row()])][0]!;
  sources.sync([a, b], 0, false);
  await sources.receive({ type: "batch", id: 1, data }, 1);
  await sources.receive({ type: "done", id: 1 }, 1);
  assert.equal(sources.snapshots().get("A")!.length, 1);
  const late = sources.receive({ type: "batch", id: 2, data }, 2);
  sources.sync([a], 0);
  sources.sync([a, { ...b, channel: 3 }], 0);
  await late;
  await sources.receive({ type: "done", id: 2 }, 2);
  assert.equal(sources.snapshots().size, 1);
  sources.query(sources.list[1]!, 5, false);
  await sources.receive({ type: "done", id: 3 }, 3);
  assert.equal(sources.snapshots().size, 1);
  sources.sync([{ ...a, channel: undefined, status: "offline" }], 0);
  assert.equal(sources.snapshots().size, 0);
});

test("用量页短断保留同一台的已提交结果，重连重查日期而不复用旧版本", async () => {
  const sent: ToProcess[] = [];
  const sources = new Sources(async m => { sent.push(m); }, () => {});
  const host = { id: "A", channel: 1, name: "A", status: "ready" as const, icon: "" };
  sources.sync([host], 0, false);
  await sources.receive({ type: "batch", id: 1, data: [...batches([row()])][0]! }, 1);
  await sources.receive({ type: "done", id: 1, revision: 9 }, 1);
  const original = sources.snapshots().get("A");
  assert.equal(original?.length, 1);
  sources.sync([{ ...host, status: "offline" }], 0);
  sources.sync([{ ...host, status: "opening" }], 0);
  assert.equal(sources.snapshots().get("A"), original);
  assert.equal(sent.length, 1);
  sources.sync([host], 0);
  assert.deepEqual(sent[1], { type: "query", id: 2, since: 0, refresh: true });
  await sources.receive({ type: "done", id: 2, replaceDays: [] }, 1);
  assert.equal(sources.snapshots().get("A"), original);
});

test("明细页重连只读取快照，其他电脑的已完成结果仍保留", async () => {
  const sent: ToProcess[] = [];
  const sources = new Sources(async m => { sent.push(m); }, () => {});
  const a = { id: "A", channel: 1, name: "A", status: "ready" as const, icon: "" };
  const b = { ...a, id: "B", channel: 2 };
  sources.sync([a, b], 10, false);
  await sources.receive({ type: "done", id: 1 }, 1);
  await sources.receive({ type: "done", id: 2 }, 2);
  sources.sync([a, { ...b, channel: 3 }], 10, false);
  assert.deepEqual(sent.at(-1), { type: "query", id: 3, since: 10, refresh: false });
  assert.equal(sources.switching, false);
  await sources.receive({ type: "done", id: 3 }, 3);
  assert.deepEqual([...sources.snapshots().keys()], ["A", "B"]);
});

test("跨机同一模型，按每次请求的上下文分档并保留 Agent 自报费用", () => {
  const price = pricer({ m: { input: 1, output: 1, tiers: [{ tier: { type: "context", size: 200_000 }, input: 4, output: 4 }] } });
  const sources = new Map([["A", [row({ model: "m", input: 150_000 })]],
    ["B", [row({ key: "long", model: "m", input: 150_000, cacheRead: 100_000 }), row({ key: "paid", cost: 0.25 })]]]);
  const report = summarize({ range: "all", origin: "all" }, merge(sources, 0), price, stamp(10));
  assert.equal(report.totals.cost, 1.4);
  assert.equal(report.groups.host.rows.find(r => r.key === "B")?.cost, 1.25);
});

test("切换范围时保留旧数据，断线立即移除，首台完成后不混入其他电脑的旧范围", async () => {
  const sources = new Sources(async () => {}, () => {});
  const hosts = ["A", "B", "C"].map((id, i) => ({ id, name: id, icon: "", channel: i + 1, status: "ready" as const }));
  sources.sync(hosts, 0, false);
  const data = [...batches([row()])][0]!;
  for (const { channel } of hosts) {
    await sources.receive({ type: "batch", id: channel, data }, channel);
    await sources.receive({ type: "done", id: channel }, channel);
  }
  for (const source of sources.list) sources.query(source, 10, false);
  assert.equal(sources.switching, true);
  assert.equal(sources.snapshots().size, 3);
  sources.sync([...hosts.slice(0, 2), { ...hosts[2]!, status: "offline", channel: undefined }], 10);
  await sources.receive({ type: "done", id: 6 }, 3);
  await sources.receive({ type: "batch", id: 4, data }, 1);
  assert.deepEqual([...sources.snapshots().keys()], ["A", "B"]);
  await sources.receive({ type: "done", id: 5 }, 2);
  assert.equal(sources.switching, false);
  assert.deepEqual([...sources.snapshots()], [["B", []]]);
  await sources.receive({ type: "done", id: 4 }, 1);
  assert.equal(sources.snapshots().get("A")?.length, 1);
});

test("近期缓存按输入加权，缺失留空，自选日期不限制近一年和近 30 天的辅助图", () => {
  const now = new Date(2026, 0, 4, 23).getTime();
  const at = (n: number) => midnight(now, n) + 5 * 3_600_000;
  const query: Query = { origin: "all", range: "custom", start: at(-2), end: at(-1), filters: { host: "A", project: "/work" } };
  const report = summarize(query, [
    row({ at: at(-3), input: 0, output: 90 }),
    row({ at: at(-2), input: 10, cacheRead: 80, cacheWrite: 10, output: 15 }),
    row({ at: at(0), input: 20, cacheRead: 0 }),
    row({ at: at(-1), host: "B" }), row({ at: at(-1), project: "/other" }),
    row({ at: at(-40), cacheRead: 4 }),
  ], () => undefined, now);
  assert.equal(report.history.length, 365);
  assert.equal(report.history[364]!.at, midnight(now));
  assert.equal(report.previous.requests, 1);
  assert.deepEqual(report.history.slice(-4).map(hitRate), [undefined, 0.8, undefined, 0]);
  assert.equal(hitRate(sum(report.history.slice(-7))), 80 / 120);
  assert.equal(tokensOf(report.totals), 115);
  assert.equal(report.totals.unpriced, 1);
  assert.equal(report.hours[5]!.requests, 3);
  assert.deepEqual(report.buckets.map(b => b.requests), [1, 0]);
  assert.equal(report.options.host.length, 2);
  assert.equal(historyStart(query, now), midnight(now, -364) - 600_000);
});

test("一天按当地小时，90 天按日，一年按周，所有分组都保留", () => {
  const now = new Date(2026, 10, 1, 21).getTime();
  const items = Array.from({ length: 130 }, (_, i) => row({ at: now, project: "/p" + i, calls: 2 }));
  const report = (range: Query["range"]) => summarize({ range, origin: "all" }, items, () => 1, now);
  assert.equal(report("today").buckets.length, (midnight(now, 1) - midnight(now)) / 3_600_000);
  assert.equal(report("90d").buckets.length, 90);
  const year = report("1y");
  assert.equal(year.buckets.length, 53);
  assert.equal(year.groups.project.rows.length, 130);
  assert.equal(year.buckets[52]!.harnesses.claude!.requests, 260);
  assert.equal(year.buckets[52]!.end, midnight(now));
  assert.deepEqual(sum(year.buckets), year.totals);
});

test("只有已提交的变化推进版本，补写输出沿用原时间，会话归类变化重新读取", async () => {
  const { store, put } = setup();
  put(".claude/projects/x/c.jsonl", lines(claude("c", 1, 10)));
  await scan(store);
  const first = store.revision;
  await scan(store);
  assert.equal(store.changesSince(first), Infinity);
  assert.throws(() => store.transaction(() => {
    store.saveTenon([record("claude", "c1", 2)]);
    throw new Error("rollback");
  }));
  assert.equal(store.revision, first);
  put(".claude/projects/x/c.jsonl", lines(claude("c", 4, 1000)));
  await scan(store);
  assert.equal(store.changesSince(first), stamp(1));
  const next = store.revision;
  await scan(store, [record("claude", "c1", 2)]);
  assert.equal(store.changesSince(next), 0);
  assert.equal(store.changesSince(first), 0);
  store.close();
});

test("分批发送期间提交新记录，读完的仍是同一个版本，下一次能补齐", async () => {
  const { store, put } = setup();
  put(".claude/projects/p/c.jsonl", lines(claude("a", 1, 1), claude("b", 2, 2)));
  await scan(store);
  const version = store.revision;
  const reading = store.rows(0);
  assert.equal(reading.next().value.output, 1);
  put(".claude/projects/p/c.jsonl", lines(claude("a", 1, 1), claude("b", 2, 20), claude("c", 3, 3)));
  await scan(store);
  assert.deepEqual([...reading].map(r => r.output), [2]);
  assert.deepEqual([...store.rows(store.changesSince(version))].map(r => r.output), [20, 3]);
  store.close();
});

test("打开时逐台展示快照，首次扫描残留的旧版记录不计入，重连不沿用版本", async () => {
  const sent: ToProcess[] = [];
  const sources = new Sources(async m => { sent.push(m); }, () => {});
  const a = { id: "A", channel: 1, name: "A", status: "ready" as const, icon: "" };
  const b = { ...a, id: "B", channel: 2 };
  const scan = { type: "scan" as const, running: true, done: 0, total: 1, failed: 0 };
  const data = JSON.stringify([row()]);
  sources.sync([a, b], 0);
  assert.deepEqual(sent[0], { type: "query", id: 1, since: 0 });
  await sources.receive({ ...scan, at: 123 }, 1);
  await sources.receive({ type: "batch", id: 1, plain: true, data }, 1);
  await sources.receive({ type: "done", id: 1, revision: 0 }, 1);
  assert.equal(sources.snapshots().get("A")?.length, 1);
  assert.deepEqual(sent[2], { type: "query", id: 3, since: 0, refresh: true, revision: 0 });
  await sources.receive({ ...scan, running: false }, 2);
  await sources.receive({ type: "batch", id: 2, plain: true, data }, 2);
  await sources.receive({ type: "done", id: 2 }, 2);
  assert.equal(sources.snapshots().has("B"), false);
  assert.deepEqual(sent[3], { type: "query", id: 4, since: 0, refresh: true });
  await sources.receive({ type: "batch", id: 4, plain: true, data }, 2);
  await sources.receive({ type: "done", id: 4 }, 2);
  assert.equal(sources.snapshots().size, 2);
  sources.sync([{ ...a, channel: 3 }, b], 0);
  assert.deepEqual(sent[4], { type: "query", id: 5, since: 0 });
  await sources.receive({ type: "done", id: 3, revision: 1 }, 1);
  assert.deepEqual([...sources.snapshots().keys()], ["B"]);
});

test("自动刷新不重叠、没有变化不清空、有变化只替换尾部，兼容旧版全量", async () => {
  const sent: ToProcess[] = [], events: boolean[] = [];
  const sources = new Sources(async m => { sent.push(m); }, (changed: boolean) => { events.push(changed); });
  sources.sync([{ id: "A", channel: 1, name: "A", status: "ready", icon: "" }], 0);
  const refresh = () => sources.query(sources.list[0]!, 0, true);
  const batch = (id: number, items: Row[]) =>
    sources.receive({ type: "batch", id, data: [...batches(items)][0]! }, 1);
  refresh();
  assert.equal(sent.length, 1);
  await sources.receive({ type: "scan", running: false, at: 1, done: 0, total: 0, failed: 0 }, 1);
  await batch(1, [row({ at: 1 }), row({ at: 2 })]);
  await sources.receive({ type: "done", id: 1, revision: 10 }, 1);
  refresh();
  assert.deepEqual(sent[1], { type: "query", id: 2, since: 0, refresh: true, revision: 10 });
  await sources.receive({ type: "done", id: 2, revision: 10 }, 1);
  refresh();
  await batch(3, [row({ at: 2, output: 200 }), row({ at: 3 })]);
  assert.equal(sources.snapshots().get("A")!.length, 2);
  await sources.receive({ type: "done", id: 3, revision: 11, replaceFrom: 2 }, 1);
  assert.deepEqual(sources.snapshots().get("A")!.map(r => r.output), [0, 200, 0]);
  refresh();
  await sources.receive({ type: "error", id: 4 }, 1);
  assert.equal(sources.snapshots().get("A")!.length, 3);
  refresh();
  await sources.receive({ type: "done", id: 5 }, 1);
  assert.deepEqual(sources.snapshots().get("A"), []);
  assert.deepEqual(events, [true, false, true, false, true]);
});

test("跨日补写、归属变更、进程重启及范围边界变化后逐日替换和全量一致", async () => {
  const setupResult = setup();
  let store = setupResult.store;
  const day = 86_400_000;
  const start = stamp(0);
  const request = (key: string, offset: number, output = 1) => ({
    key, at: start + offset, harness: "claude", session: key, root: key === "child" ? "parent" : undefined,
    input: 1, cacheRead: 0, cacheWrite: 0, cacheWriteLong: 0, calls: 1, output,
  });
  store.saveFile("deleted", "1", [request("a", 0), request("b", 1), request("child", day), request("c", 2 * day)]);
  let known: Record<string, string> = {};
  const saved = new Map<number, unknown[]>();
  function compare(changed: number, since = 0) {
    const days: Record<string, string> = {};
    const blocks = [...store.changes(since, known, days)];
    assert.equal(new Set(blocks.map(b => b.day)).size, changed);
    for (const date of saved.keys()) if (days[date] !== known[date]) saved.delete(date);
    for (const { day, data } of blocks) {
      const rows = JSON.parse(gunzipSync(Buffer.from(data, "base64")).toString());
      saved.set(day, (saved.get(day) ?? []).concat(rows));
    }
    known = days;
    const result = [...saved].sort(([a], [b]) => a - b).flatMap(([, rows]) => rows);
    assert.deepEqual(result, JSON.parse(JSON.stringify([...store.rows(since)])));
  }
  compare(3);
  compare(0);
  store.close();
  store = new Store(join(setupResult.home, "usage.db"));
  compare(0);
  store.saveFile("late", "2", [request("a", 3 * day, 100)]);
  store.saveFile("new", "3", [request("d", 5 * day)]);
  compare(2);
  await scan(store, [record("claude", "parent", 6 * 86400)]);
  compare(2);
  await scan(store, [record("claude", "parent", 6 * 86400, { projectPath: "/moved" })]);
  assert.equal([...store.rows(0)].find(r => r.session === "child")?.project, "/moved");
  compare(2);
  compare(1, start + 1);
  compare(0, start + day);
  compare(1);
  assert.throws(() => store.transaction(() => {
    store.saveFile("rollback", "4", [request("a", 0, 500)]);
    throw new Error("rollback");
  }));
  compare(0);
  store.close();
});

test("逐日发送时提交新记录不会污染本次读事务或下次的摘要", () => {
  const { store } = setup();
  const a = record("claude", "s", 0), b = record("claude", "s", 86400);
  store.saveTenon([a, b]);
  const before = [...store.rows(0)];
  const days = {};
  const reading = store.changes(0, {}, days);
  const first = reading.next().value!;
  store.saveTenon([record("claude", "s", 86401)]);
  const sent = [first, ...reading].flatMap(({ data }) => JSON.parse(gunzipSync(Buffer.from(data, "base64")).toString()));
  assert.deepEqual(sent, JSON.parse(JSON.stringify(before)));
  assert.equal([...store.changes(0, days, {})].length, 1);
  store.close();
});

test("手机按天替换只在完成时生效，离线读缓存后不触发扫描", async () => {
  const sent: ToProcess[] = [];
  const sources = new Sources(async m => { sent.push(m); }, () => {});
  const host = { id: "A", channel: 1, name: "A", status: "ready" as const, icon: "" };
  const day = 86_400_000;
  const scan = { type: "scan" as const, at: 100, running: false, done: 0, total: 0, failed: 0 };
  sources.sync([host], 0);
  await sources.receive(scan, 1);
  const pack = (at: number) => [...batches([row({ at })])][0]!;
  await sources.receive({ type: "batch", id: 1, data: pack(1), more: [pack(day), pack(2 * day)] }, 1);
  await sources.receive({ type: "done", id: 1 }, 1);
  await sources.receive({ type: "batch", id: 2, plain: true, data: JSON.stringify([row({ at: 2 })]) }, 1);
  assert.equal(sources.snapshots().get("A")?.length, 3);
  await sources.receive({ type: "done", id: 2, replaceDays: [0, 2] }, 1);
  assert.deepEqual(sources.snapshots().get("A")?.map(r => r.at), [2, day]);
  sources.sync([{...host, channel: 2, status: "offline"}], 0);
  await sources.receive(scan, 2);
  await sources.receive({ type: "batch", id: 3, plain: true, data: JSON.stringify([row()]) }, 2);
  await sources.receive({ type: "done", id: 3 }, 2);
  assert.equal(sources.snapshots().get("A")?.length, 1);
  sources.query(sources.list[0]!, 0, true);
  assert.equal(sent.length, 3);
});

test("中英文 Token 缩写都使用 K、M、B，进位时不显示 1,000K", () => {
  assert.deepEqual([0, 975, 1500, 999_950, 1_240_000, 3_500_000_000].map(compact), ["0", "975", "1.5K", "1M", "1.24M", "3.5B"]);
});

test("费用及命中率排序：缺失值始终排在最后，真正的 0 仍参与排序", () => {
  const now = stamp(1);
  const report = summarize({ range: "today", origin: "all" }, [
    row({ project: "free", input: 20, cost: 0 }), row({ project: "paid", cacheRead: 10, cost: 1 }),
    row({ project: "unknown", input: 0, output: 70 }),
  ], r => r.cost ?? undefined, now);
  for (const key of ["cost", "hit"] as const) {
    for (const asc of [true, false]) {
      const sorted = sortRows(report.groups.project.rows, { key, asc }, r => r.key);
      assert.deepEqual(sorted.map(r => r.key), asc ? ["free", "paid", "unknown"] : ["paid", "free", "unknown"]);
    }
  }
});

test("顶部缓存命中率概览固定统计近 7 天，不随自选或长日期范围改变", () => {
  const now = new Date(2027, 0, 1, 15).getTime();
  const atDay = (offset: number) => midnight(now, offset) + 3_600_000;
  const items = [
    // 近 7 天：命中 80 / (80 + 20) = 80%
    row({ at: atDay(-1), input: 20, cacheRead: 80, cacheWrite: 0 }),
    // 前 7 天（-14..-8）：命中 60 / (60 + 40) = 60%，环比上升 20 个百分点
    row({ at: atDay(-10), input: 40, cacheRead: 60, cacheWrite: 0 }),
    // 更早（-20 天）：极低命中率，选中 30 天或自选跨年范围时不应拉低顶部缓存概览
    row({ at: atDay(-20), input: 900, cacheRead: 100, cacheWrite: 0 }),
  ];
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = { tenonPanel: { environment: { locale: "zh" } } };
  try {
    const query: Query = { range: "custom", start: atDay(-20), end: atDay(0), origin: "all" };
    const report = summarize(query, items, () => undefined, now);
    const html = summary({ report, view: { ...query, filters: {}, metric: "tokens", dimension: "harness", interval: 5 }, mobile: false, details: false, hosts: [] });
    assert.ok(html.includes("80%"));
    assert.ok(html.includes("20 个百分点"));
    assert.ok(html.includes("命中 80"));
    assert.ok(!html.includes("2026/"));
    assert.ok(!html.includes("scope-note"));
  } finally {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWindow;
  }
});
