// 临时的主目录、真实 daemon 和桌面端。须在 desktop 仓的目录下运行，见 README。
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type ElectronApplication, type Page } from "../../../../desktop/node_modules/@playwright/test/index.mjs";
import { launchDesktop, stop, tenon } from "../../../../desktop/e2e/desktop";

const shots = join(tmpdir(), "tn-w2-usage-plugins");
export const shot = (page: Page, name: string) => page.screenshot({ path: join(shots, name + ".png"), scale: "css", animations: "disabled" });

/** sessions 是各 Agent 新建任务时用的原生会话 ID，tasks 是要先建好的任务。 */
export async function run(prepare: (home: string) => void, sessions: Record<string, string>, use: (page: Page, home: string) => Promise<void>) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "tn-u-")));
  const sockets = new Set<Socket>();
  const owner = createServer(socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  }).listen(join(home, "owner.sock"));
  await once(owner, "listening");
  const env = { ...process.env, TENON_HOME: home, HOME: home, TN_SESSIONS: JSON.stringify(sessions) } as NodeJS.ProcessEnv;
  for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "PI_CODING_AGENT_DIR", "ANTIGRAVITY_HOME", "GROK_HOME"]) delete env[name];
  let app: ElectronApplication | undefined;
  let daemon: ReturnType<typeof fork> | undefined;
  try {
    prepare(home);
    const project = join(home, "sample");
    mkdirSync(project);
    tenon(home, "project", "add", project);
    daemon = fork(join(import.meta.dirname, "daemon.mjs"), [], { env });
    await once(daemon, "message", { signal: AbortSignal.timeout(10_000) });
    const { runtimes } = tenon(home, "runtimes") as { runtimes: { id: string; harness: string }[] };
    for (const { id, harness } of runtimes) {
      const session = tenon(home, "session", "create", "--project", project, "--runtime", id, "--title", harness);
      tenon(home, "send", session.id, "看看这个项目");
    }
    app = await launchDesktop(home, home);
    const page = await app.firstWindow();
    page.setDefaultTimeout(8_000);
    await use(page, home);
  } catch (error) {
    await app?.windows()[0]?.screenshot({ path: join(shots, `failure-${test.info().line}.png`) }).catch(() => {});
    throw error;
  } finally {
    await app?.close();
    if (daemon) await stop(daemon, "SIGTERM");
    const closed = once(owner, "close");
    owner.close();
    for (const socket of sockets) socket.end();
    await closed;
    rmSync(home, { recursive: true, force: true });
  }
}

/** 切换语言后按 Esc 回到原来的界面。 */
export async function language(page: Page, name: "中文" | "English") {
  await page.getByRole("button", { name: /^(设置|Settings)$/ }).click();
  await page.getByRole("combobox", { name: /^(语言|Language)$/ }).click();
  await page.locator('[data-open] [role="listbox"]').getByRole("option", { name, exact: true }).click();
  await page.getByRole("heading", { name: name === "中文" ? "设置" : "Settings", level: 2 }).waitFor();
  await page.keyboard.press("Escape");
}
