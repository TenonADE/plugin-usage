// 插件进程入口：stdio JSON-RPC。
import { createInterface } from "node:readline";
import type { PluginRpcId, PluginRpcMessage } from "@tenonade/protocol/plugin-rpc";
import type { ToPage, ToProcess } from "./messages.ts";
import snapshot from "./prices.json" with { type: "json" };
import { download, type Prices } from "./prices.ts";
import { batches } from "./batches.ts";
import { Scanner } from "./scanner.ts";
import { Store, type Digests, type DayBlock } from "./store.ts";

const write = (message: PluginRpcMessage) => process.stdout.write(`${JSON.stringify(message)}\n`);
// 只写错误信息，不含对话内容。
const log = (message: string) => write({ jsonrpc: "2.0", method: "log", params: { level: "warn", message } });

const waiting = new Map<PluginRpcId, PromiseWithResolvers<unknown>>();
let nextId = 0;

function call(message: { method: "host.request" | "host.panelMessage"; params: object }) {
  const id = ++nextId;
  const reply = Promise.withResolvers<unknown>();
  waiting.set(id, reply);
  write({ jsonrpc: "2.0", id, ...message } as PluginRpcMessage);
  return reply.promise;
}

/** 本机页面的价格通道与各台电脑的数据通道分开。 */
const viewers = new Set<string>();
type Query = Extract<ToProcess, { type: "query" }>;
const pages = new Map<string, Query>();
const pending = new Set<string>();
const push = (streamId: string, payload: ToPage) => call({ method: "host.panelMessage", params: { streamId, payload } });
function broadcast(ids: Iterable<string>, payload: ToPage) {
  for (const id of ids) void push(id, payload).catch(() => {});
}

const store = new Store("usage.db");
const scanner = new Scanner(store, command => call({ method: "host.request", params: { command } }), status => broadcast(pages.keys(), status));

function loadPrices() {
  const at = Number(store.get("pricesAt"));
  const snapshotAt = Date.parse(snapshot.at);
  const cached = at > snapshotAt && store.get("prices");
  if (cached) return { at, prices: JSON.parse(cached) as Prices };
  return { at: snapshotAt, prices: snapshot.prices };
}
let pricing: ReturnType<typeof loadPrices> | undefined;
let updating = false;
const priceStatus = (failed = false): ToPage => ({ type: "prices", updating, ...(pricing ??= loadPrices()), ...(failed && { failed: true as const }) });

/** 一次只提交一批，等宿主给额度再读下一批。关闭或改范围后停止。 */
async function sendRows(streamId: string, query: Query) {
  const { id, since } = query;
  try {
    if (query.days) {
      // 只有同一数据通道、同一查询范围才会带 revision。跨连接只比较日期摘要。
      const revision = store.revision;
      if (query.revision === revision) return void await push(streamId, { type: "done", id, revision });
      const days: Digests = {};
      // 一次传多个日期，避免每天一次往返。单个块的大小已由 batches 限制。
      let blocks: DayBlock[] = [];
      let size = 0;
      for (const block of store.changes(since, query.days, days)) {
        if (blocks.length && size + block.data.length > 768 * 1024) {
          await push(streamId, { type: "blocks", id, blocks });
          if (pages.get(streamId) !== query) return;
          blocks = [];
          size = 0;
        }
        blocks.push(block);
        size += block.data.length + 64;
      }
      if (blocks.length) await push(streamId, { type: "blocks", id, blocks });
      if (pages.get(streamId) === query) await push(streamId, { type: "done", id, days, revision });
      return;
    }
    const revision = store.revision;
    const changed = store.changesSince(query.revision);
    if (changed === Infinity) return void await push(streamId, { type: "done", id, revision });
    const from = Math.max(since, changed);
    for (const data of batches(store.rows(from))) {
      await push(streamId, { type: "batch", id, data });
      if (pages.get(streamId) !== query) return;
    }
    await push(streamId, { type: "done", id, revision, ...(from > since && { replaceFrom: from }) });
  } catch {
    if (pages.get(streamId) === query) await push(streamId, { type: "error", id }).catch(() => {});
  }
}

async function scan() {
  if (scanner.status.running) return;
  try {
    await scanner.run();
  } catch (error) {
    log((error as Error).message);
  }
  for (const id of pending) void sendRows(id, pages.get(id)!);
  pending.clear();
}

async function updatePrices() {
  if (updating) return;
  updating = true;
  broadcast(viewers, priceStatus());
  let failed = false;
  try {
    const prices = await download();
    store.transaction(() => {
      store.set("prices", JSON.stringify(prices));
      store.set("pricesAt", String(Date.now()));
    });
    pricing = loadPrices();
  } catch (error) {
    failed = true;
    log((error as Error).message);
  }
  updating = false;
  broadcast(viewers, priceStatus(failed));
}

function receive(streamId: string, message: ToProcess) {
  switch (message.type) {
    case "prices":
      viewers.add(streamId);
      return broadcast([streamId], priceStatus());
    case "query": {
      if (!Number.isFinite(message.since)) return;
      pages.set(streamId, message);
      // 省略 refresh 是打开页面时先取快照。显式 false 是切换范围，仍等当前扫描结束。
      if (message.refresh || (message.refresh === false && scanner.status.running)) {
        pending.add(streamId);
        if (scanner.status.running) return broadcast([streamId], scanner.status);
        return void scan();
      }
      pending.delete(streamId);
      broadcast([streamId], scanner.status);
      // 首次扫描可能只存了一部分，等页面请求刷新后再发。
      if (message.refresh === undefined && !scanner.status.at) return broadcast([streamId], { type: "done", id: message.id });
      return void sendRows(streamId, message);
    }
    case "cancel": return scanner.cancel();
    case "updatePrices": if (viewers.has(streamId)) void updatePrices();
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line) as PluginRpcMessage;
  if (!("method" in message)) {
    const reply = waiting.get(message.id!);
    waiting.delete(message.id!);
    if ("error" in message) reply?.reject(new Error(message.error.message));
    else reply?.resolve(message.result);
    continue;
  }
  switch (message.method) {
    case "initialize":
      write({ jsonrpc: "2.0", id: message.id, result: null });
      break;
    case "shutdown":
      scanner.cancel();
      write({ jsonrpc: "2.0", id: message.id, result: null });
      break;
    case "panel.open":
      write({ jsonrpc: "2.0", id: message.id, result: null });
      break;
    case "panel.message": receive(message.params.streamId, message.params.payload as object as ToProcess); break;
    case "panel.close":
      viewers.delete(message.params.streamId);
      pending.delete(message.params.streamId);
      pages.delete(message.params.streamId);
      // 没有人看就不继续占用磁盘，下次打开接着扫。
      if (!pages.size) scanner.cancel();
      break;
    default:
      if ("id" in message) write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Unknown method" } });
  }
}

process.exit();
