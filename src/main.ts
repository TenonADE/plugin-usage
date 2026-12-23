// 插件进程入口：stdio JSON-RPC。
import { createInterface } from "node:readline";
import type { PluginRpcId, PluginRpcMessage } from "@tenonade/protocol/plugin-rpc";
import { ORIGINS, RANGES, type Query, type ToPage, type ToProcess } from "./messages.ts";
import snapshot from "./prices.json" with { type: "json" };
import { download, pricer, type Prices } from "./prices.ts";
import { since, summarize } from "./report.ts";
import { Scanner } from "./scanner.ts";
import { Store } from "./store.ts";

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

/** 打开的页面和它们正在看的范围。 */
const pages = new Map<string, Query>();
// 页面关闭后发送会失败，不用处理。
const push = (streamId: string, payload: ToPage) => void call({ method: "host.panelMessage", params: { streamId, payload } }).catch(() => {});
const broadcast = (payload: ToPage) => { for (const streamId of pages.keys()) push(streamId, payload); };

// 当前目录就是宿主给的插件数据目录。
const store = new Store("usage.db");
const scanner = new Scanner(store, command => call({ method: "host.request", params: { command } }), broadcast);

function loadPrices() {
  const at = Number(store.get("pricesAt"));
  const snapshotAt = Date.parse(snapshot.at);
  const cached = at > snapshotAt && store.get("prices");
  if (cached) return { at, prices: JSON.parse(cached) as Prices };
  return { at: snapshotAt, prices: snapshot.prices };
}
let pricing = loadPrices();
let updating = false;

const priceStatus = (failed = false): ToPage => ({ type: "prices", updating, at: pricing.at, ...(failed && { failed: true as const }) });

function report(streamId: string) {
  const query = pages.get(streamId);
  if (!query) return;
  const now = Date.now();
  push(streamId, { type: "report", report: summarize(query, store.rows(since(query, now)), pricer(pricing.prices), now) });
}
const reportAll = () => { for (const streamId of pages.keys()) report(streamId); };

async function scan() {
  try {
    await scanner.run();
  } catch (error) {
    log((error as Error).message);
  }
  reportAll();
}

async function updatePrices() {
  if (updating) return;
  updating = true;
  broadcast(priceStatus());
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
  broadcast(priceStatus(failed));
  if (!failed) reportAll();
}

function receive(streamId: string, message: ToProcess) {
  if (!pages.has(streamId)) return;
  switch (message.type) {
    case "query":
      if (!RANGES.includes(message.query.range) || !ORIGINS.includes(message.query.origin)) return;
      pages.set(streamId, message.query);
      return report(streamId);
    case "scan": return void scan();
    case "cancel": return scanner.cancel();
    case "updatePrices": return void updatePrices();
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
    case "panel.open": {
      const { streamId } = message.params;
      write({ jsonrpc: "2.0", id: message.id, result: null });
      pages.set(streamId, { range: "7d", origin: "all" });
      push(streamId, priceStatus());
      push(streamId, scanner.status);
      void scan();
      break;
    }
    case "panel.message": receive(message.params.streamId, message.params.payload as object as ToProcess); break;
    case "panel.close":
      pages.delete(message.params.streamId);
      // 没有人看就不继续占用磁盘，下次打开接着扫。
      if (!pages.size) scanner.cancel();
      break;
    default:
      if ("id" in message) write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Unknown method" } });
  }
}

process.exit();
