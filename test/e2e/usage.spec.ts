import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "../../../../desktop/node_modules/@playwright/test/index.mjs";
import { Store } from "../../src/store";
import { english, run, shot } from "./setup";

const web = (page: Page) => page.locator("main iframe, section iframe").filter({ visible: true }).first().contentFrame();
const overflow = (page: Page) => web(page).locator("html").evaluate(element => element.scrollWidth - element.clientWidth);

/** 自编的四十天用量，数字按固定规律变化。 */
function prepare(home: string) {
  const put = (path: string, rows: object[]) => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  };
  const now = Date.now();
  const times = Array.from({ length: 160 }, (_, index) => ({ index, at: new Date(now - index * 6 * 3_600_000).toISOString(), size: 1 + index * 7 % 5 }));
  put(".claude/projects/-demo/c1.jsonl", times.map(({ index, at, size }) => ({ type: "assistant", requestId: "r" + index, sessionId: "c1", cwd: "/demo/website", timestamp: at,
    message: { model: "claude-opus-demo", usage: { input_tokens: 900 * size, cache_read_input_tokens: 60_000 * size, cache_creation_input_tokens: 4000 * size, output_tokens: 1500 * size } } })));
  put(".codex/sessions/x.jsonl", [{ type: "session_meta", payload: { id: "x1", cwd: "/demo/mobile-app" } },
    ...times.filter(({ index }) => index % 2).map(({ index, at, size }) => ({ type: "token_usage_record", timestamp: at,
      payload: { response_id: "x" + index, model: "gpt-demo", usage: { input_tokens: 80_000 * size, cached_input_tokens: 70_000 * size, output_tokens: 900 * size } } }))]);
  put(".pi/agent/sessions/-/1_p1.jsonl", [{ type: "session", id: "p1", cwd: "/demo/website" },
    ...times.filter(({ index }) => index % 3 === 0).map(({ index, at, size }) => ({ type: "message", id: "p" + index, timestamp: at,
      message: { model: "unpriced-demo", usage: { input: 9000 * size, output: 800 * size, cacheRead: 20_000 * size, cacheWrite: 0 } } }))]);
  const data = join(home, "plugin-data/usage");
  mkdirSync(data, { recursive: true });
  const store = new Store(join(data, "usage.db"));
  // 预先放好价格，用例不联网。
  store.set("prices", JSON.stringify({ "claude-opus-demo": { input: 5, output: 25, cache_read: 0.5, cache_write: 6.25 }, "gpt-demo": { input: 2, output: 10, cache_read: 0.2 } }));
  store.set("pricesAt", String(now));
  store.close();
}

test("打开就有汇总，切换范围、来源和分组，宽窄、深浅和英文界面", async () => {
  await run(prepare, { claude: "c1" }, async page => {
    await page.getByRole("group").getByRole("button", { name: "用量", exact: true }).click();
    const frame = web(page);
    await expect(frame.locator(".updated")).toBeVisible();
    await expect(frame.getByRole("row", { name: /Claude/ })).toBeVisible();
    await expect(frame.getByRole("row", { name: /^Pi/ })).toContainText("没有价格");
    await shot(page, "usage");
    await frame.getByRole("button", { name: "30 天" }).click();
    await frame.getByRole("button", { name: "费用", exact: true }).click();
    await frame.getByRole("button", { name: "项目", exact: true }).click();
    await expect(frame.getByRole("row", { name: /mobile-app/ })).toBeVisible();
    await shot(page, "usage-cost");
    await frame.locator(".column").last().hover();
    await expect(frame.locator(".tooltip")).toContainText("估算费用");
    // 各段填满整根柱子。
    const [bar, top] = await Promise.all([".bar", ".segment"].map(part => frame.locator(".column").last().locator(part).first().boundingBox()));
    expect(top!.y).toBeCloseTo(bar!.y, 0);
    expect(await frame.locator(".column").last().locator(".bar").evaluate(bar => bar.getBoundingClientRect().bottom - bar.lastElementChild!.getBoundingClientRect().bottom)).toBeLessThan(1);
    await shot(page, "usage-hover");

    // 在 Tenon 里打开过的会话按 Tenon 的项目算。
    await frame.getByRole("button", { name: "在 Tenon 里" }).click();
    await expect(frame.getByRole("row", { name: /sample/ })).toBeVisible();
    await expect(frame.getByRole("row", { name: /mobile-app/ })).toHaveCount(0);
    await frame.getByRole("button", { name: "全部来源" }).click();

    await frame.getByRole("button", { name: "模型", exact: true }).click();
    await page.evaluate(() => window.tenon!.setTheme({ appearance: "dark" }));
    await expect(frame.locator("html")).toHaveAttribute("data-appearance", "dark");
    await shot(page, "usage-dark");
    await page.evaluate(() => window.tenon!.setTheme({ appearance: "light" }));
    await english(page);
    if (!await frame.getByText("Estimated cost").isVisible()) await page.getByRole("button", { name: "Usage", exact: true }).click();
    await expect(web(page).getByText("Estimated cost")).toBeVisible();
    await shot(page, "usage-en");
    expect(await overflow(page)).toBe(0);
    await page.setViewportSize({ width: 720, height: 800 });
    expect(await overflow(page)).toBe(0);
    await shot(page, "usage-narrow-en");
  });
});
