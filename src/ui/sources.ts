import type { PanelHost } from "@tenonade/protocol/panel";
import type { ToPage, ToProcess } from "../messages.ts";
import type { RequestRow } from "../store.ts";

type Scan = Extract<ToPage, { type: "scan" }>;
interface Source {
  host: PanelHost;
  scan?: Scan;
  rows?: RequestRow[];
  pending?: RequestRow[];
  id?: number;
  failed?: boolean;
}

/** 每台电脑独立提交完整的一批结果。channel 隔离重连，id 隔离切换范围和刷新。 */
export class Sources {
  list: Source[] = [];
  private next = 0;
  private send: (message: ToProcess, channel: number) => Promise<void>;
  private changed: () => void;

  constructor(send: Sources["send"], changed: () => void) {
    this.send = send;
    this.changed = changed;
  }

  sync(hosts: PanelHost[], since: number) {
    this.list = hosts.map(host => {
      const current = this.list.find(s => s.host.channel !== undefined && s.host.channel === host.channel);
      if (current) {
        current.host = host;
        return current;
      }
      const source = { host };
      this.query(source, since, true);
      return source;
    });
  }

  query(source: Source, since: number, refresh: boolean) {
    const { channel } = source.host;
    if (channel === undefined) return;
    const id = ++this.next;
    Object.assign(source, { id, pending: [], failed: false });
    if (!refresh) delete source.rows;
    void this.send({ type: "query", id, since, refresh }, channel)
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
        const bytes = Uint8Array.from(atob(message.data), char => char.charCodeAt(0));
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
        const rows = await new Response(stream).json() as RequestRow[];
        pending.push(...rows);
        return;
      } catch {
        if (pending !== source.pending) return;
      }
    }
    source.failed = message.type !== "done";
    source.rows = source.failed ? undefined : source.pending;
    delete source.pending;
    this.changed();
  }

  snapshots() {
    const all = new Map<string, RequestRow[]>();
    for (const { host, rows } of this.list) if (rows) all.set(host.id, rows);
    return all;
  }
}
