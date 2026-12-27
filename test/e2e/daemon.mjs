// 只有 Agent 是模拟的，原生会话 ID 由用例指定，对应自编的本机记录。在 desktop 仓的目录下运行。
import { resolve } from "node:path";

const { startDaemon } = await import(resolve("../daemon/dist/api/server.js"));
const { Items } = await import(resolve("../daemon/dist/runtime/items.js"));

const drivers = Object.entries(JSON.parse(process.env.TN_SESSIONS)).map(([harness, nativeSessionId]) => {
  const session = {
    nativeSessionId,
    async *sendTurn(turn) {
      const items = new Items();
      yield* items.text(turn.id, "agentMessage", "好的。");
      yield items.put({ type: "agentMessage", id: turn.id, status: "completed", text: "好的。" });
      yield { type: "UsageUpdated", inputTokens: 1, outputTokens: 1, request: { at: Date.now(), model: "demo", inputTokens: 1, outputTokens: 1 } };
      yield { type: "TurnEnded", status: "completed" };
    },
    async cancelTurn() {},
    async close() {},
  };
  return {
    harness, accountId: "default", systemInstructions: true,
    capabilities: {
      resume: true, steer: false, sessionMcp: false, disableBuiltinTools: false, nativeRemoteExec: false, permissionRequest: false,
      subSessions: false, usageReport: true, reasoning: false, plan: false, planMode: false, subagents: false, fork: false,
      contextCompaction: false, imageInput: false, permissionModes: ["full-access"], defaultPermissionMode: "full-access",
    },
    async startSession() { return session; },
    async resumeSession() { return session; },
  };
});
const daemon = await startDaemon({ drivers, builtins: resolve("../daemon/dist/builtins") });
process.once("SIGTERM", async () => {
  await daemon.close();
  process.disconnect();
});
process.once("disconnect", () => void daemon.close());
process.send("ready");
