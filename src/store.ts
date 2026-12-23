// 扫描结果存在插件数据目录的 usage.db。只有时间、模型、目录、token 数和 ID，不含对话内容。
import { DatabaseSync } from "node:sqlite";
import type { UsageRecord } from "@tenonade/protocol";
import type { Usage } from "./readers.ts";

/** 解析方法变了就加一，旧结果全部重新扫描。 */
const VERSION = 2;

/** Tenon 收到回复比助手自己记下的时间略晚。 */
const LAG_MS = 2000;
/** agy 记的是开始时间，与 Tenon 相差整个生成过程。 */
const MATCH_MS = 600_000;

const tenonKey = ({ runId, request: { at, inputTokens, cacheReadTokens = 0, outputTokens = 0 } }: UsageRecord) =>
  `tenon:${runId}:${at}:${inputTokens}:${cacheReadTokens}:${outputTokens}`;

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
        DELETE FROM meta WHERE key = 'scannedAt';
        CREATE TABLE files (path TEXT PRIMARY KEY, stamp TEXT NOT NULL) STRICT;
        CREATE TABLE requests (
          key TEXT PRIMARY KEY, tenon INTEGER NOT NULL, harness TEXT NOT NULL, session TEXT NOT NULL, root TEXT, at INTEGER NOT NULL,
          model TEXT, project TEXT, input INTEGER NOT NULL, cacheRead INTEGER NOT NULL, cacheWrite INTEGER NOT NULL,
          cacheWriteLong INTEGER NOT NULL, output INTEGER NOT NULL, calls INTEGER NOT NULL, cost REAL
        ) STRICT;
        CREATE INDEX requests_by_time ON requests(at);
        CREATE INDEX requests_by_tokens ON requests(input, cacheRead, cacheWrite, at);
        -- 本机记录里有用量的原生会话（含子 agent），以及已经读到的最晚时间。
        CREATE TABLE native (harness TEXT NOT NULL, session TEXT NOT NULL, until INTEGER NOT NULL, PRIMARY KEY (harness, session)) STRICT;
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

  /** 已经在事务里时并入外层，整批一起生效。 */
  transaction<T>(run: () => T) {
    if (this.db.isTransaction) return run();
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
    this.db.prepare(`INSERT INTO requests VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET output = max(output, excluded.output) WHERE excluded.output > output`)
      .run(key, Number(tenon), harness, session, root ?? null, at, model ?? null, project ?? null, input, cacheRead, cacheWrite,
        cacheWriteLong, output, calls, cost ?? null);
  }

  saveFile(path: string, stamp: string, requests: Usage[]) {
    this.transaction(() => {
      const native = this.db.prepare("INSERT INTO native VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET until = max(until, excluded.until)");
      for (const usage of requests) {
        this.insert(usage, false);
        for (const session of [usage.session, usage.root]) if (session) native.run(usage.harness, session, usage.at);
      }
      this.db.prepare("INSERT OR REPLACE INTO files VALUES (?, ?)").run(path, stamp);
    });
  }

  /** 这一页里有没有还没存过的。 */
  hasNew(records: UsageRecord[]) {
    const find = this.db.prepare("SELECT 1 FROM requests WHERE key = ?");
    return records.some(record => record.nativeSessionId && !find.get(tenonKey(record)));
  }

  saveTenon(records: UsageRecord[]) {
    this.transaction(() => {
      const known = this.db.prepare(`INSERT INTO tenon VALUES (?, ?, ?)
        ON CONFLICT DO UPDATE SET project = coalesce(excluded.project, project)`);
      for (const record of records) {
        const { runtimeId, nativeSessionId, projectPath, request } = record;
        // 旧 daemon 不给原生会话 ID，无法与本机记录核对，宁可不计。
        if (!nativeSessionId) continue;
        // Runtime ID 由设备、助手和账号三段组成。
        const harness = decodeURIComponent(runtimeId.split(":")[1] ?? "");
        const { at, model, inputTokens, cacheReadTokens = 0, cacheWriteTokens = 0, outputTokens = 0, calls = 1 } = request;
        known.run(harness, nativeSessionId, projectPath ?? null);
        this.insert({
          key: tenonKey(record), harness, session: nativeSessionId, at, model, project: projectPath,
          input: inputTokens, cacheRead: cacheReadTokens, cacheWrite: cacheWriteTokens, cacheWriteLong: 0, output: outputTokens, calls,
        }, true);
      }
    });
  }

  /**
   * 去重后的请求。以各 harness 的本机记录为准，它更完整，也包含 Tenon 之外的。
   * Tenon 自己的记录只补本机记录还没有的：会话在另一台电脑上运行，或最近的请求还没写进、读到本机记录。
   * 两边没有共同的请求 ID。同一请求的输入和缓存 token 总是相等，时间相差很小，据此认出；输出和模型有时只有一边有，不参与比较。
   * 早于本机已读到的时间却对不上的不计，宁可少算也不重复。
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
      WHERE r.at >= ? AND NOT (r.tenon AND (
        EXISTS (SELECT 1 FROM native n WHERE n.harness = r.harness AND n.session = r.session AND n.until >= r.at - ${LAG_MS})
        OR EXISTS (SELECT 1 FROM requests n WHERE NOT n.tenon AND n.harness = r.harness AND r.session IN (n.session, n.root) AND n.input = r.input
          AND n.cacheRead = r.cacheRead AND n.cacheWrite = r.cacheWrite AND n.at BETWEEN r.at - ${MATCH_MS} AND r.at + ${MATCH_MS})
      ))
    `).iterate(since) as Iterable<unknown> as Iterable<Row>;
  }
}
