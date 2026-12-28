// 手机只运行 App 随附的页面。电脑提供数据，不向任何一台电脑提供别处的记录或网页代码。
import type { JsonValue, PanelEnvironment, PanelFromPage, PanelHost, PanelToPage, TenonPanel } from "@tenonade/protocol/panel";
import snapshot from "../prices.json" with { type: "json" };
import { download, type Prices } from "../prices.ts";

type PriceTable = { at: number; prices: Prices };
type Init = { type: "init"; environment: PanelEnvironment; state?: JsonValue; pricing?: PriceTable; active: boolean; closable: boolean };
type Incoming = PanelToPage | Init | { type: "active"; active: boolean } | { type: "closable"; closable: boolean } | { type: "back" };

declare global {
  interface Window {
    TenonUsage?: { postMessage(message: string): void };
    usageReceive(message: Incoming): void;
  }
}

function post(message: PanelFromPage | { type: "loaded"; inflate: boolean } | { type: "ready" | "close" } | { type: "pricing"; pricing: PriceTable }) {
  const data = JSON.stringify(message);
  if (window.TenonUsage) window.TenonUsage.postMessage(data);
  else window.parent.postMessage(data, "*");
}

let environment: PanelEnvironment;
let onEnvironment: ((env: PanelEnvironment) => void) | undefined;
let onHosts: ((hosts: PanelHost[]) => void) | undefined;
let onMessage: Parameters<TenonPanel["onMessage"]>[0];
const waiting = new Map<number, { resolve(): void; reject(reason: Error): void }>();
const queues = new Map<number, Promise<void>>();
let nextId = 0;
let pricing: PriceTable = { at: Date.parse(snapshot.at), prices: snapshot.prices };
let updating = false;

function apply(env: PanelEnvironment) {
  environment = env;
  const root = document.documentElement;
  root.lang = env.locale;
  root.dataset.appearance = env.appearance;
  root.dataset.size = env.theme["--tn-step"];
  for (const [key, value] of Object.entries(env.theme)) root.style.setProperty(key, value);
  onEnvironment?.(env);
}

/** 平板分栏时从图标栏切走，最外层不显示返回。 */
const setClosable = (closable: boolean) => document.documentElement.toggleAttribute("data-rooted", !closable);

/** 页面透出 App 的背景，筛选栏吸顶后才需要底色遮住滚过的图表。 */
const main = document.querySelector<HTMLElement>("#scroll")!;
main.addEventListener("scroll", () => {
  const bar = main.querySelector(".settings-bar");
  main.toggleAttribute("data-stuck", !!bar && main.scrollTop > 0 && bar.getBoundingClientRect().top <= main.getBoundingClientRect().top);
});

async function prices(update: boolean) {
  const publish = (failed = false) => onMessage({ type: "prices", updating, failed, ...pricing } as object as JsonValue);
  if (!update || updating) return publish();
  updating = true;
  await publish();
  let failed = false;
  try {
    pricing = { prices: await download(), at: Date.now() };
    post({ type: "pricing", pricing });
  } catch {
    failed = true;
  }
  updating = false;
  await publish(failed);
}

function install({ state, pricing: saved, environment: env, active, closable }: Init) {
  if (window.tenonPanel) return;
  if (saved && saved.at > pricing.at) pricing = saved;
  apply(env);
  setClosable(closable);
  window.tenonPanel = {
    ready: Promise.resolve({ context: {}, state }),
    get environment() { return environment; },
    send(payload, channel) {
      if (channel === undefined) return prices((payload as { type: string }).type === "updatePrices");
      const id = ++nextId;
      return new Promise<void>((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        post({ type: "send", id, channel, payload });
      });
    },
    onMessage(listener) { onMessage = listener; },
    onHosts(listener) {
      onHosts = listener;
      window.dispatchEvent(new CustomEvent("usage-active", { detail: active }));
      post({ type: "ready" });
    },
    onEnvironment(listener) { onEnvironment = listener; },
    update(change) { post({ type: "update", change }); },
    onOpen() {},
    open() {},
  };
  void import("./panel.ts");
}

window.usageReceive = message => {
  switch (message.type) {
    case "init": return install(message);
    case "active": window.dispatchEvent(new CustomEvent("usage-active", { detail: message.active })); break;
    case "closable": setClosable(message.closable); break;
    case "back": window.dispatchEvent(new Event("usage-back")); break;
    case "environment": apply(message.environment); break;
    case "hosts":
      for (const id of queues.keys()) if (!message.hosts.some(h => h.channel === id)) queues.delete(id);
      onHosts?.(message.hosts);
      break;
    case "sent": {
      const send = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) send?.reject(new Error(message.error));
      else send?.resolve();
      break;
    }
    case "message": {
      const { channel, payload } = message;
      if (channel === undefined) return;
      const queue = queues.get(channel) ?? Promise.resolve();
      queues.set(channel, queue.then(() => onMessage(payload, channel))
        .catch(() => console.warn("Usage panel message failed"))
        .finally(() => post({ type: "received", channel })));
      break;
    }
  }
};
if (window.parent !== window) window.addEventListener("message", e => {
  if (e.source === window.parent && typeof e.data === "string") window.usageReceive(JSON.parse(e.data) as Incoming);
});
window.addEventListener("usage-close", () => post({ type: "close" }));
post({ type: "loaded", inflate: typeof DecompressionStream === "undefined" });
