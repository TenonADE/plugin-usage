import type { PanelHost } from "@tenonade/protocol/panel";
import type { ToPage, ToProcess } from "../messages.ts";
import type { RequestRow } from "../store.ts";

type Scan = Extract<ToPage, { type: "scan" }>;
interface Source {
  host: PanelHost;
  scan?: Scan;
  opening?: "cache" | "refresh";
  rows?: RequestRow[];
  pending?: RequestRow[];
  id?: number;
  revision?: number;
  since?: number;
  failed?: boolean;
}

/** 每台电脑独立提交完整的一批结果。channel 隔离重连，id 隔离切换范围和刷新。 */
export class Sources {
  list: Source[] = [];
  switching = false;
  private next = 0;
  private send: (message: ToProcess, channel: number) => Promise<void>;
  private changed: (dataChanged: boolean) => void;

  constructor(send: Sources["send"], changed: Sources["changed"]) {
    this.send = send;
    this.changed = changed;
  }

  sync(hosts: PanelHost[], since: number, refresh = true) {
    this.list = hosts.map(host => {
      const current = this.list.find(s => s.host.channel !== undefined && s.host.channel === host.channel);
      if (current) {
        const connected = host.status === "ready" && current.host.status !== "ready";
        current.host = host;
        // 桌面保留已显示的日块。换线后重查摘要，旧连接的版本号不再有效。
        if (connected && refresh && !current.pending) {
          delete current.revision;
          current.opening = undefined;
          this.query(current, since, true);
        }
        return current;
      }
      const source: Source = { host, opening: refresh ? "cache" : undefined };
      this.query(source, since, false);
      return source;
    });
    if (!this.list.some(s => s.pending)) this.switching = false;
  }

  query(source: Source, since: number, refresh: boolean) {
    const { channel } = source.host;
    if (channel === undefined || (refresh && source.host.status === "offline")) return;
    if (refresh && source.pending) return;
    const id = ++this.next;
    const revision = refresh && source.rows && source.since === since ? source.revision : undefined;
    source.since = since;
    if (revision === undefined) delete source.revision;
    Object.assign(source, { id, pending: [], failed: false });
    if (!refresh && source.rows) this.switching = true;
    void this.send({ type: "query", id, since, ...(source.opening !== "cache" && { refresh }), ...(revision !== undefined && { revision }) }, channel)
      .catch(() => this.receive({ type: "error", id }, channel));
  }

  async receive(message: ToPage, channel: number) {
    const source = this.list.find(s => s.host.channel === channel);
    if (!source || message.type === "prices") return;
    if (message.type === "scan") {
      source.scan = message;
      return;
    }
    if (source.id !== message.id || !source.pending) return;
    if (message.type === "batch") {
      const pending = source.pending;
      try {
        // iOS 15 的 WebView 没有 DecompressionStream，由 Flutter 在本机解压。
        const chunks = [message.data, ...(message.more ?? [])];
        if (message.plain) {
          for (const chunk of chunks) pending.push(...JSON.parse(chunk) as RequestRow[]);
        } else {
          const groups = await Promise.all(chunks.map(async data => {
            const raw = atob(data);
            const bytes = new Uint8Array(raw.length);
            for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
            const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
            return await new Response(stream).json() as RequestRow[];
          }));
          for (const rows of groups) pending.push(...rows);
        }
        return;
      } catch {
        if (pending !== source.pending) return;
      }
    }
    const refresh = source.host.status === "ready" && source.opening === "cache" && message.type === "done";
    source.opening = refresh ? "refresh" : undefined;
    // 旧进程可能发来首次扫描中断时存下的部分记录，不能据此做增量刷新。
    if (refresh && !source.scan?.at) {
      delete source.pending;
      return this.query(source, source.since!, true);
    }
    // 切换范围期间仍保留各电脑的旧记录，取消勾选可以单独移除。
    // 第一台完整返回时一起撤下旧范围，后续只并入同一范围的结果。
    if (this.switching && message.type === "done") {
      for (const item of this.list) {
        delete item.rows;
        delete item.revision;
      }
      this.switching = false;
    }
    const { pending } = source;
    delete source.pending;
    source.failed = message.type !== "done";
    if (message.type !== "done") {
      if (this.switching && !this.list.some(item => item.pending)) this.switching = false;
      return this.changed(false);
    }
    if (message.revision !== undefined && message.revision === source.revision) return this.changed(false);
    if (message.replaceDays && source.rows) {
      const days = new Set(message.replaceDays);
      if (!days.size) return this.changed(false);
      source.rows = source.rows.filter(row => !days.has(Math.floor(row.at / 86_400_000))).concat(pending)
        .sort((a, b) => a.at - b.at);
      return this.changed(true);
    }
    const from = message.replaceFrom;
    source.rows = from !== undefined && source.rows
      ? source.rows.filter(row => row.at < from).concat(pending)
      : pending;
    source.revision = message.revision;
    if (refresh) this.query(source, source.since!, true);
    this.changed(true);
  }

  snapshots() {
    const all = new Map<string, RequestRow[]>();
    for (const { host, rows } of this.list) if (rows) all.set(host.id, rows);
    return all;
  }
}
