// 从各 harness 自己的本机记录里取出每次请求的用量。只读，不取对话内容。
// key 用来去重：续接和分叉会把旧请求抄进新文件，同一次请求在各处的 key 相同。
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { eachLine } from "./lines.ts";

export interface Usage {
  key: string;
  harness: string;
  /** 所在的原生会话，子 agent 有自己的会话时另记它所属的主会话。 */
  session: string;
  root?: string;
  at: number;
  model?: string;
  project?: string;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  /** cacheWrite 中保留 1 小时的部分，价格不同。 */
  cacheWriteLong: number;
  output: number;
  /** 只有合计时，合计了几次请求。 */
  calls: number;
  /** harness 自己给出的费用，美元。 */
  cost?: number;
}

export interface Reader {
  files(): Promise<string[]>;
  read(path: string, add: (usage: Usage) => void): Promise<void>;
}

type Fields = Record<string, unknown>;
const object = (value: unknown): Fields => value && typeof value === "object" ? value as Fields : {};
const string = (value: unknown) => typeof value === "string" && value ? value : undefined;
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : 0;
const time = (value: unknown) => typeof value === "number" ? value : Date.parse(String(value)) || 0;

const root = (variable: string, ...fallback: string[]) => process.env[variable] || join(homedir(), ...fallback);
/** 没装过的 Agent 没有这个目录。 */
const list = async (directory: string, recursive = false) =>
  (await readdir(directory, { recursive }).catch((): string[] => [])).map(name => join(directory, name));

/** 某一行写坏了不影响其他行。 */
function parse(line: string): Fields {
  try {
    return object(JSON.parse(line));
  } catch {
    return {};
  }
}

const claude: Reader = {
  async files() {
    const files = await list(join(root("CLAUDE_CONFIG_DIR", ".claude"), "projects"), true);
    return files.filter(path => /\.jsonl(\.record)?$/.test(path));
  },
  async read(path, add) {
    /** 压缩等内部请求的模型写在前一行。 */
    let sent: string | undefined;
    await eachLine(path, ['"usage"', '"sent"'], line => {
      const row = parse(line);
      const call = object(row.attachment);
      if (call.type === "model_call" && call.sent) sent = string(object(call.sent).model);
      const came = object(call.came);
      const message = row.type === "assistant" ? object(row.message) : call.type === "model_call" ? { usage: came.usage, model: sent } as Fields : {};
      const usage = object(message.usage);
      const model = string(message.model);
      const id = string(row.requestId) ?? string(came.requestId) ?? string(message.id);
      // <synthetic> 是 Claude Code 自己写的提示，没有请求。
      if (typeof usage.input_tokens !== "number" || model === "<synthetic>" || !id) return;
      add({
        key: "claude:" + id, harness: "claude", session: string(row.sessionId) ?? basename(path, ".jsonl"), at: time(row.timestamp),
        model, project: string(row.cwd), input: usage.input_tokens, cacheRead: number(usage.cache_read_input_tokens),
        cacheWrite: number(usage.cache_creation_input_tokens),
        cacheWriteLong: number(object(usage.cache_creation).ephemeral_1h_input_tokens), output: number(usage.output_tokens), calls: 1,
      });
    });
  },
};

const codex: Reader = {
  async files() {
    const home = root("CODEX_HOME", ".codex");
    const files = await Promise.all(["sessions", "archived_sessions"].map(name => list(join(home, name), true)));
    return files.flat().filter(path => /\.jsonl(\.zst)?$/.test(path));
  },
  async read(path, add) {
    let session: string | undefined;
    let main: string | undefined;
    let project: string | undefined;
    let model: string | undefined;
    /** 子 agent 的文件开头是从父会话抄来的历史。 */
    let start = 0;
    let records = false;
    let last = 0;
    await eachLine(path, ['"session_meta"', '"turn_context"', '"token_usage_record"', '"token_count"'], line => {
      const row = parse(line);
      const payload = object(row.payload);
      if (row.type === "session_meta") {
        if (session) return;
        session = string(payload.id);
        main = string(payload.parent_thread_id) && string(payload.session_id);
        project = string(payload.cwd);
        start = number(payload.subagent_history_start_ordinal);
      } else if (row.type === "turn_context") {
        model = string(payload.model) ?? model;
      } else {
        const record = row.type === "token_usage_record";
        const info = object(payload.info);
        if (!record && (row.type !== "event_msg" || payload.type !== "token_count" || records)) return;
        const total = number(object(info.total_token_usage).total_tokens);
        // 旧版只有 token_count，仅更新额度时会重复上一次的数字。
        if (!record && total === last) return;
        last = total;
        records ||= record;
        if (!session || typeof row.ordinal === "number" && row.ordinal < start) return;
        const usage = object(record ? payload.usage : info.last_token_usage);
        const at = time(row.timestamp);
        const cacheRead = number(usage.cached_input_tokens);
        const cacheWrite = number(usage.cache_write_input_tokens);
        add({
          key: "codex:" + (string(payload.response_id) ?? `${session}:${at}:${total}`), harness: "codex", session, root: main, at,
          model: string(payload.model) ?? model, project, input: Math.max(0, number(usage.input_tokens) - cacheRead - cacheWrite),
          cacheRead, cacheWrite, cacheWriteLong: 0, output: number(usage.output_tokens), calls: 1,
        });
      }
    });
  },
};

const pi: Reader = {
  async files() {
    const files = await list(join(root("PI_CODING_AGENT_DIR", ".pi", "agent"), "sessions"), true);
    return files.filter(path => path.endsWith(".jsonl"));
  },
  async read(path, add) {
    let session = basename(path, ".jsonl").split("_").at(-1)!;
    let project: string | undefined;
    let model: string | undefined;
    await eachLine(path, ['"usage"', '"type":"session"', '"model_change"'], line => {
      const row = parse(line);
      if (row.type === "session") {
        session = string(row.id) ?? session;
        project = string(row.cwd);
      }
      if (row.type === "model_change") model = string(row.modelId) ?? model;
      const message = row.type === "message" ? object(row.message) : row;
      const usage = object(message.usage);
      if (typeof usage.input !== "number") return;
      const at = time(row.timestamp);
      const total = number(object(usage.cost).total);
      add({
        key: "pi:" + (string(message.responseId) ?? `${String(row.id)}:${at}`), harness: "pi", session, at, model: string(message.model) ?? model, project,
        input: usage.input, cacheRead: number(usage.cacheRead), cacheWrite: number(usage.cacheWrite), cacheWriteLong: 0,
        output: number(usage.output), calls: 1,
        // 没有配置价格的模型写的是 0，不代表免费。
        ...(total > 0 && { cost: total }),
      });
    });
  },
};

interface Workspace { project?: string; root?: string }
let workspaces: { stamp: number; map: Map<string, Workspace> } | undefined;

/** 对话记录里没有目录，另从 agy 的会话列表取。immutable 保证不在它的目录里留下临时文件。 */
function agyWorkspaces(home: string) {
  if (workspaces && Date.now() - workspaces.stamp < 60_000) return workspaces.map;
  const map = new Map<string, Workspace>();
  try {
    const url = pathToFileURL(join(home, "conversation_summaries.db"));
    url.searchParams.set("immutable", "1");
    const db = new DatabaseSync(url, { readOnly: true });
    try {
      for (const row of db.prepare("SELECT conversation_id AS id, workspace_uris AS uris, parent_conversation_id AS parent FROM conversation_summaries").iterate()) {
        const [uri] = JSON.parse(String(row.uris) || "[]") as string[];
        map.set(String(row.id), { project: uri?.startsWith("file://") ? fileURLToPath(uri) : undefined, root: string(row.parent) });
      }
    } finally {
      db.close();
    }
  } catch {
    // 没有这个库或结构变了时，只是不知道项目。
  }
  workspaces = { stamp: Date.now(), map };
  return map;
}

const agyHome = () => root("ANTIGRAVITY_HOME", ".gemini", "antigravity-cli");
const agy: Reader = {
  async files() {
    const sessions = await list(join(agyHome(), "brain"));
    const files = await Promise.all(sessions.map(directory => list(join(directory, ".system_generated", "logs"))));
    return files.flat().filter(path => basename(path) === "transcript.jsonl");
  },
  async read(path, add) {
    const session = basename(dirname(dirname(dirname(path))));
    const { project, root } = agyWorkspaces(agyHome()).get(session) ?? {};
    await eachLine(path, ['"input_tokens"'], line => {
      const row = parse(line);
      if (typeof row.input_tokens !== "number") return;
      const { step_index: step, created_at: created } = row;
      const output = number(row.output_tokens);
      add({
        // 分叉会整段复制，步骤和时间不变。
        key: `agy:${String(created)}:${String(step)}:${row.input_tokens}:${output}`, harness: "agy", session, root, at: time(created),
        model: string(row.model), project, input: row.input_tokens, cacheRead: number(row.cache_read_tokens),
        cacheWrite: 0, cacheWriteLong: 0, output, calls: 1,
      });
    });
  },
};

const grok: Reader = {
  async files() {
    const groups = await list(join(root("GROK_HOME", ".grok"), "sessions"));
    const sessions = (await Promise.all(groups.map(group => list(group)))).flat();
    const files = await Promise.all(sessions.map(directory => list(directory)));
    return files.flat().filter(path => basename(path) === "usage.json");
  },
  async read(path, add) {
    const data = object(JSON.parse(await readFile(path, "utf8")));
    const session = string(data.sessionId) ?? basename(dirname(path));
    const summary = parse(await readFile(join(dirname(path), "summary.json"), "utf8").catch(() => ""));
    const project = string(object(summary.info).cwd);
    for (const turn of Array.isArray(data.turns) ? data.turns.map(object) : []) {
      const at = time(turn.endedAt);
      for (const [model, value] of Object.entries(object(turn.modelUsage))) {
        const usage = object(value);
        const calls = number(usage.modelCalls);
        if (!calls) continue;
        const cacheRead = number(usage.cachedReadTokens);
        const cacheWrite = number(usage.cacheCreationTokens);
        add({
          key: `grok:${at}:${model}:${number(usage.totalTokens)}`, harness: "grok", session, at, model, project,
          input: Math.max(0, number(usage.inputTokens) - cacheRead - cacheWrite), cacheRead, cacheWrite, cacheWriteLong: 0,
          output: number(usage.outputTokens), calls,
          // 费用单位是百亿分之一美元。
          ...(typeof usage.costUsdTicks === "number" && { cost: usage.costUsdTicks / 1e10 }),
        });
      }
    }
  },
};

export const readers: Reader[] = [claude, codex, pi, agy, grok];
