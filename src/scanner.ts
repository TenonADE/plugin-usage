// 扫描本机记录和 Tenon 的用量记录。多个页面共用一次扫描。
// 首次扫描边读边存，取消后接着读。之后的扫描读完才一起存，中途取消或出错时仍是上一次的完整结果。
import { stat } from "node:fs/promises";
import type { ListUsageRequests, UsageRequestPage } from "@tenonade/protocol";
import type { ToPage } from "./messages.ts";
import { readers, type Reader, type Usage } from "./readers.ts";
import type { Store } from "./store.ts";

export type Status = Extract<ToPage, { type: "scan" }>;

const REPORT_MS = 200;

export class Scanner {
  private readonly store: Store;
  private readonly request: (command: ListUsageRequests) => Promise<unknown>;
  private readonly changed: (status: Status) => void;
  private cancelled = false;
  private saves: (() => void)[] = [];
  status: Status;

  constructor(store: Store, request: (command: ListUsageRequests) => Promise<unknown>, changed: (status: Status) => void) {
    this.store = store;
    this.request = request;
    this.changed = changed;
    const at = store.get("scannedAt");
    this.status = { type: "scan", running: false, done: 0, total: 0, failed: 0, ...(at && { at: Number(at) }) };
  }

  cancel() {
    this.cancelled = true;
  }

  private update(change: Partial<Status>) {
    this.changed(this.status = { ...this.status, ...change });
  }

  async run() {
    if (this.status.running) return;
    this.cancelled = false;
    this.saves = [];
    // 先当作没有扫完，全部读完才改掉。
    this.update({ running: true, done: 0, total: 0, failed: 0, stopped: true });
    try {
      await this.tenon();
      await this.native();
      if (!this.cancelled) {
        const at = Date.now();
        this.store.transaction(() => {
          for (const save of this.saves) save();
          this.store.set("scannedAt", String(at));
        });
        this.status = { ...this.status, at, stopped: undefined };
      }
    } finally {
      this.saves = [];
      this.update({ running: false });
    }
  }

  private save(run: () => void) {
    if (this.status.at) this.saves.push(run);
    else run();
  }

  /** 从新到旧读，读到已经存过的为止。首次没有读到头时中间会缺一段，要重新读完。 */
  private async tenon() {
    let cursor: string | undefined;
    do {
      if (this.cancelled) return;
      const page = await this.request({ type: "ListUsageRequests", limit: 500, cursor }) as UsageRequestPage;
      if (this.status.at && !this.store.hasNew(page.requests)) break;
      this.save(() => this.store.saveTenon(page.requests));
      cursor = page.nextCursor;
    } while (cursor);
  }

  private async native() {
    const stamps = this.store.stamps();
    const pending: { path: string; stamp: string; reader: Reader; at: number }[] = [];
    for (const reader of readers) {
      for (const path of await reader.files()) {
        if (this.cancelled) return;
        // 刚列出就被删掉的跳过。
        const info = await stat(path).catch(() => undefined);
        if (!info) continue;
        const stamp = `${info.size} ${info.mtimeMs}`;
        if (stamps.get(path) !== stamp) pending.push({ path, stamp, reader, at: info.mtimeMs });
      }
    }
    // 先读最近的，取消或等待时近期的数字已经可用。
    pending.sort((a, b) => b.at - a.at);
    this.update({ total: pending.length });
    let reported = Date.now();
    for (const [index, { path, stamp, reader }] of pending.entries()) {
      if (this.cancelled) return;
      const found: Usage[] = [];
      try {
        await reader.read(path, usage => { if (usage.at) found.push(usage); });
        this.save(() => this.store.saveFile(path, stamp, found));
      } catch {
        this.status.failed++;
      }
      this.status.done = index + 1;
      if (Date.now() - reported > REPORT_MS) {
        reported = Date.now();
        this.update({});
      }
    }
  }
}
