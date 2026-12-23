// 扫描结果存在插件数据目录的 usage.db。只有时间、模型、目录、token 数和 ID，不含对话内容。
import { DatabaseSync } from "node:sqlite";
import type { UsageRecord } from "@tenonade/protocol";
import type { Usage } from "./readers.ts";

/** 解析方法变了就加一，旧结果全部重新扫描。 */
const VERSION = 1;

export interface Row extends Omit<Usage, "key" | "root" | "cost" | "model" | "project"> {
  root: string | null;
  model: string | null;
  project: string | null;
  cost: number | null;
  tenon: number;
}

export class Store {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    const db = this.db = new DatabaseSync(path);
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL");
    if (db.prepare("PRAGMA user_version").get()!.user_version !== VERSION) {
      db.exec(`
        DROP TABLE IF EXISTS files; DROP TABLE IF EXISTS requests; DROP TABLE IF EXISTS native; DROP TABLE IF EXISTS tenon;
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
        CREATE TABLE files (path TEXT PRIMARY KEY, stamp TEXT NOT NULL) STRICT;
        CREATE TABLE requests (
          key TEXT PRIMARY KEY, tenon INTEGER NOT NULL, harness TEXT NOT NULL, session TEXT NOT NULL, root TEXT, at INTEGER NOT NULL,
          model TEXT, project TEXT, input INTEGER NOT NULL, cacheRead INTEGER NOT NULL, cacheWrite INTEGER NOT NULL,
          cacheWriteLong INTEGER NOT NULL, output INTEGER NOT NULL, calls INTEGER NOT NULL, cost REAL
        ) STRICT;
        CREATE INDEX requests_by_time ON requests(at);
        -- 本机记录里有用量的原生会话。
        CREATE TABLE native (harness TEXT NOT NULL, session TEXT NOT NULL, PRIMARY KEY (harness, session)) STRICT;
        -- 在 Tenon 里打开过的原生会话。
        CREATE TABLE tenon (harness TEXT NOT NULL, session TEXT NOT NULL, project TEXT, PRIMARY KEY (harness, session)) STRICT;
        PRAGMA user_version = ${VERSION};
      `);
    }
  }

  close() {
    this.db.close();
  }

  get(key: string) {
    return this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value as string | undefined;
  }

  set(key: string, value: string) {
    this.db.prepare("INSERT OR REPLACE INTO meta VALUES (?, ?)").run(key, value);
  }

  stamps() {
    return new Map(this.db.prepare("SELECT path, stamp FROM files").all().map(row => [String(row.path), String(row.stamp)]));
  }

  private transaction<T>(run: () => T) {
    this.db.exec("BEGIN");
    try {
      const result = run();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** 原文件被清理后仍保留已统计的结果。 */
  private insert(usage: Usage, tenon: boolean) {
    const { key, harness, session, root, at, model, project, input, cacheRead, cacheWrite, cacheWriteLong, output, calls, cost } = usage;
    // 同一次回复可能分几行写，前面几行的输出量还没有数完，取最大的。
    return this.db.prepare(`INSERT INTO requests VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET output = max(output, excluded.output) WHERE excluded.output > output`)
      .run(key, Number(tenon), harness, session, root ?? null, at, model ?? null, project ?? null, input, cacheRead, cacheWrite,
        cacheWriteLong, output, calls, cost ?? null).changes > 0;
  }

  saveFile(path: string, stamp: string, requests: Usage[]) {
    this.transaction(() => {
      const native = this.db.prepare("INSERT OR IGNORE INTO native VALUES (?, ?)");
      for (const usage of requests) {
        this.insert(usage, false);
        native.run(usage.harness, usage.session);
      }
      this.db.prepare("INSERT OR REPLACE INTO files VALUES (?, ?)").run(path, stamp);
    });
  }

  /** 存一页 Tenon 的记录，返回其中有没有新的。 */
  saveTenon(records: UsageRecord[]) {
    return this.transaction(() => {
      const known = this.db.prepare(`INSERT INTO tenon VALUES (?, ?, ?)
        ON CONFLICT DO UPDATE SET project = coalesce(excluded.project, project)`);
      let added = false;
      for (const { runtimeId, runId, nativeSessionId, projectPath, request } of records) {
        // 旧 daemon 不给原生会话 ID，无法与本机记录核对，宁可不计。
        if (!nativeSessionId) continue;
        // Runtime ID 由设备、助手和账号三段组成。
        const harness = decodeURIComponent(runtimeId.split(":")[1] ?? "");
        const { at, model, inputTokens, cacheReadTokens = 0, cacheWriteTokens = 0, outputTokens = 0, calls = 1 } = request;
        known.run(harness, nativeSessionId, projectPath ?? null);
        added = this.insert({
          key: `tenon:${runId}:${at}:${inputTokens}:${cacheReadTokens}:${outputTokens}`, harness, session: nativeSessionId, at, model, project: projectPath,
          input: inputTokens, cacheRead: cacheReadTokens, cacheWrite: cacheWriteTokens, cacheWriteLong: 0, output: outputTokens, calls,
        }, true) || added;
      }
      return added;
    });
  }

  /**
   * 去重后的请求。以各 harness 的本机记录为准，它更完整，也包含 Tenon 之外的。
   * Tenon 自己的记录只用于本机没有记录的会话，例如在另一台电脑上运行的任务。
   * 会话在 Tenon 里打开过时，tenon 为 1，项目以 Tenon 的为准。
   */
  rows(since: number): Iterable<Row> {
    return this.db.prepare(`
      SELECT r.harness, r.session, r.root, r.at, r.model, r.input, r.cacheRead, r.cacheWrite, r.cacheWriteLong, r.output, r.calls, r.cost,
        r.tenon OR own.session IS NOT NULL OR main.session IS NOT NULL AS tenon,
        CASE WHEN own.session IS NOT NULL THEN own.project WHEN main.session IS NOT NULL THEN main.project ELSE r.project END AS project
      FROM requests r
      LEFT JOIN tenon own ON own.harness = r.harness AND own.session = r.session
      LEFT JOIN tenon main ON main.harness = r.harness AND main.session = r.root
      WHERE r.at >= ? AND NOT (r.tenon AND EXISTS (SELECT 1 FROM native n WHERE n.harness = r.harness AND n.session = r.session))
    `).iterate(since) as Iterable<unknown> as Iterable<Row>;
  }
}
