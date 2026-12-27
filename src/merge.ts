import type { RequestRow } from "./store.ts";

export interface Row extends RequestRow { host: string }

/** agy 记开始时间，Tenon 记收到回复的时间。查询时向前多取这个窗口，去重后再按本地日期截断。 */
export const MATCH_MS = 600_000;
const LAG_MS = 2000;
const sessionKey = (row: RequestRow, id = row.session) => row.harness + ":" + id;
const tokens = (row: RequestRow) => [row.input, row.cacheRead, row.cacheWrite].join(":");

interface Session {
  project: string | null;
  until: number;
  latest: Map<string, number>;
}

/** 每次从当前已完成的快照重新合并，不修改原始记录，取消勾选后单侧记录可以重新计入。 */
export function* merge(sources: Map<string, RequestRow[]>, since: number): Generator<Row> {
  const sessions = new Map<string, Session>();
  const native = new Map<string, Row>();
  const supplemental = new Map<string, Row>();
  for (const [host, rows] of sources) {
    for (const row of rows) {
      if (row.tenon) {
        const key = sessionKey(row);
        const known = sessions.get(key);
        if (!known) sessions.set(key, { project: row.project, until: 0, latest: new Map() });
        else if (!row.native && row.project) known.project = row.project;
      }
      const map = row.native ? native : supplemental;
      const old = map.get(row.key);
      if (!old || old.output < row.output) map.set(row.key, { ...row, host });
    }
  }

  // 原生请求有固定 key，镜像和续接拷贝的历史只计一次。子 Agent 也推进主会话的已读时间。
  for (const row of native.values()) {
    const own = sessions.get(sessionKey(row));
    const main = row.root ? sessions.get(sessionKey(row, row.root)) : undefined;
    for (const session of [own, main]) {
      if (!session) continue;
      session.until = Math.max(session.until, row.at);
      const key = tokens(row);
      session.latest.set(key, Math.max(session.latest.get(key) ?? 0, row.at));
    }
    const session = own ?? main;
    if (session) {
      row.tenon = 1;
      row.project = session.project;
    }
    if (row.at >= since) yield row;
  }

  // 输出和模型可能只有一边有。早于已读进度又对不上的请求，宁可少算。
  const seen = new Map<string, string>();
  for (const row of supplemental.values()) {
    if (row.at < since) continue;
    const session = sessions.get(sessionKey(row))!;
    if (row.at <= session.until + LAG_MS) continue;
    const latest = session.latest.get(tokens(row));
    if (latest !== undefined && row.at - latest <= MATCH_MS) continue;
    // 同一事件在两台电脑上可能有不同的 Run ID，时间和 token 仍来自同一帧。
    const key = sessionKey(row) + ":" + row.at + ":" + tokens(row);
    const previous = seen.get(key);
    if (previous && previous !== row.host) continue;
    seen.set(key, row.host);
    yield row;
  }
}
