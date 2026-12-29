// 扫描结果存在插件数据目录的 usage.db。只有时间、模型、目录、token 数和 ID，不含对话内容。
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { UsageRecord } from "@tenonade/protocol";
import { batches } from "./batches.ts";
import type { Usage } from "./readers.ts";

/** 原始日志可能已被清理，不能为刷新摘要而升级版本、重建历史。 */
const VERSION = 2;

// Runtime ID 由设备、Agent 和账号三段组成。
const harnessOf = (id: string) => decodeURIComponent(id.split(":")[1] ?? "");
const tenonKey = ({ runId, request: { at, inputTokens, cacheReadTokens = 0, outputTokens = 0 } }: UsageRecord) =>
  `tenon:${runId}:${at}:${inputTokens}:${cacheReadTokens}:${outputTokens}`;

export interface RequestRow extends Omit<Usage, "root" | "cost" | "model" | "project"> {
  root: string | null;
  model: string | null;
  project: string | null;
  cost: number | null;
  /** 记录来源和会话归类是两回事。 */
  native: number;
  tenon: number;
}

const DAY = 86_400_000;
export type Digests = Record<string, string>;
export interface DayBlock { day: number; data: string }

export class Store {
  private readonly db: DatabaseSync;

  // 旧页面和桌面沿用当前连接内的版本。
  private readonly digests = new Map<number, string>();
  private readonly dirtyDays = new Set<number>();
  revision = 0;
  private dirtyFrom = Infinity;
  private lastChange = 0;

  /** 只保留最近一笔事务的边界。错过多笔，或者会话归属改变时重新取全量。 */
  changesSince(revision?: number) {
    if (revision === this.revision) return Infinity;
    return revision === this.revision - 1 ? this.lastChange : 0;
  }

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
    this.dirtyFrom = Infinity;
    this.dirtyDays.clear();
    this.db.exec("BEGIN");
    try {
      const result = run();
      this.db.exec("COMMIT");
      if (this.dirtyFrom !== Infinity) {
        if (this.dirtyFrom === 0) this.digests.clear();
        else for (const day of this.dirtyDays) this.digests.delete(day);
        this.revision++;
        this.lastChange = this.dirtyFrom;
      }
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
    const updated = this.db.prepare(`INSERT INTO requests VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET output = max(output, excluded.output) WHERE excluded.output > output RETURNING at`)
      .get(key, Number(tenon), harness, session, root ?? null, at, model ?? null, project ?? null, input, cacheRead, cacheWrite,
        cacheWriteLong, output, calls, cost ?? null);
    if (updated) {
      this.dirtyFrom = Math.min(this.dirtyFrom, Number(updated.at));
      this.dirtyDays.add(Math.floor(Number(updated.at) / DAY));
    }
  }

  saveFile(path: string, stamp: string, requests: Usage[]) {
    this.transaction(() => {
      for (const usage of requests) this.insert(usage, false);
      this.db.prepare("INSERT OR REPLACE INTO files VALUES (?, ?)").run(path, stamp);
    });
  }

  /** 这一页里有没有还没存过的。 */
  hasNew(records: UsageRecord[]) {
    // 同一请求的项目或原生会话归属也可能变化。
    const find = this.db.prepare(`SELECT t.project FROM requests r
      JOIN tenon t ON t.harness = ? AND t.session = ? WHERE r.key = ?`);
    return records.some(record => {
      if (!record.nativeSessionId) return false;
      const saved = find.get(harnessOf(record.runtimeId), record.nativeSessionId, tenonKey(record));
      return !saved || (record.projectPath != null && record.projectPath !== saved.project);
    });
  }

  saveTenon(records: UsageRecord[]) {
    this.transaction(() => {
      const known = this.db.prepare(`INSERT INTO tenon VALUES (?, ?, ?)
        ON CONFLICT DO UPDATE SET project = excluded.project
        WHERE excluded.project IS NOT NULL AND excluded.project IS NOT project`);
      for (const record of records) {
        const { runtimeId, nativeSessionId, projectPath, request } = record;
        // 旧 daemon 不给原生会话 ID，无法与本机记录核对，宁可不计。
        if (!nativeSessionId) continue;
        const harness = harnessOf(runtimeId);
        const { at, model, inputTokens, cacheReadTokens = 0, cacheWriteTokens = 0, outputTokens = 0, calls = 1 } = request;
        // 新归类的会话及子 Agent 可能已有更早的原生记录。
        if (known.run(harness, nativeSessionId, projectPath ?? null).changes) this.dirtyFrom = 0;
        this.insert({
          key: tenonKey(record), harness, session: nativeSessionId, at, model, project: projectPath,
          input: inputTokens, cacheRead: cacheReadTokens, cacheWrite: cacheWriteTokens, cacheWriteLong: 0, output: outputTokens, calls,
        }, true);
      }
    });
  }

  /** 保留原始请求和去重标识。跨电脑的会话归类、请求去重和计价由页面统一处理。 */
  *rows(since: number): IterableIterator<RequestRow> {
    // 分批发送时扫描可能提交。独立读连接让整次迭代都看到开始时的版本。
    using reader = new DatabaseSync(this.db.location()!, { readOnly: true });
    yield* this.select(reader, since, Number.MAX_SAFE_INTEGER);
  }

  /** 分块只用 UTC 日，页面仍按查看设备的时区统计。摘要覆盖归类和项目在内的全部返回字段。
   * 读事务跨批次保持同一快照。发送期间有新提交时，不能把旧摘要写回新版本。
   */
  *changes(since: number, known: Digests, days: Digests): Generator<DayBlock> {
    using reader = new DatabaseSync(this.db.location()!, { readOnly: true });
    reader.exec("BEGIN");
    const revision = this.revision;
    const dates = reader.prepare(`SELECT DISTINCT CAST(at / ${DAY} AS INTEGER) AS day FROM requests WHERE at >= ? ORDER BY day`);
    for (const item of dates.iterate(since)) {
      const day = Number(item.day);
      const start = Math.max(since, day * DAY);
      const whole = start === day * DAY && revision === this.revision;
      let digest = whole ? this.digests.get(day) : undefined;
      let rows: RequestRow[] | undefined;
      if (!digest) {
        rows = [...this.select(reader, start, (day + 1) * DAY)];
        const hash = createHash("sha256");
        for (const row of rows) hash.update(JSON.stringify(row));
        digest = hash.digest("base64url");
        if (whole) this.digests.set(day, digest);
      }
      days[day] = digest;
      if (known[day] === digest) continue;
      for (const data of batches(rows ?? this.select(reader, start, (day + 1) * DAY))) yield { day, data };
    }
  }

  private select(reader: DatabaseSync, since: number, until: number) {
    return reader.prepare(`
      SELECT r.key, NOT r.tenon AS native, r.harness, r.session, r.root, r.at, r.model,
        r.input, r.cacheRead, r.cacheWrite, r.cacheWriteLong, r.output, r.calls, r.cost,
        r.tenon OR own.session IS NOT NULL OR main.session IS NOT NULL AS tenon,
        CASE WHEN own.session IS NOT NULL THEN own.project WHEN main.session IS NOT NULL THEN main.project ELSE r.project END AS project
      FROM requests r
      LEFT JOIN tenon own ON own.harness = r.harness AND own.session = r.session
      LEFT JOIN tenon main ON main.harness = r.harness AND main.session = r.root
      WHERE r.at >= ? AND r.at < ? ORDER BY r.at, r.key
    `).iterate(since, until) as Iterable<unknown> as Iterable<RequestRow>;
  }
}
