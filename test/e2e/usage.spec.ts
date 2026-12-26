import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "../../../../desktop/node_modules/@playwright/test/index.mjs";
import { Store } from "../../src/store";
import { language, run, shot } from "./setup";

const web = (page: Page) => page.locator("main iframe, section iframe").filter({ visible: true }).first().contentFrame();
const overflow = (page: Page) => web(page).locator("html").evaluate(element => element.scrollWidth - element.clientWidth);

/** 自编的四十天用量，数字按固定规律变化。更早的一天只有没有价格的请求。 */
function prepare(home: string, prices = true) {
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
      message: { model: "unpriced-demo", usage: { input: 9000 * size, output: 800 * size, cacheRead: 20_000 * size, cacheWrite: 0 } } })),
    { type: "message", id: "old", timestamp: new Date(now - 60 * 86_400_000).toISOString(), message: { model: "unpriced-demo", usage: { input: 9000, output: 800, cacheRead: 0, cacheWrite: 0 } } }]);
  if (!prices) return;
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
    await expect(frame.locator(".scope")).toHaveText("最近 7 天，包括在 Tenon 里的用量，和在 Tenon 之外直接使用助手的用量。费用是估算，不是账单。");
    for (const title of ["总览", "每日趋势", "明细"]) {
      const section = frame.getByRole("region", { name: title, exact: true });
      await expect(section.getByRole("heading", { name: title })).toBeVisible();
      await expect(section.locator(".card")).toHaveCount(1);
      await expect(section.locator(".card")).toHaveCSS("padding", "16px");
    }
    const title = (await page.getByRole("heading", { name: "用量", exact: true }).boundingBox())!;
    const overview = (await frame.locator(".stats").boundingBox())!;
    expect(Math.abs(overview.x - title.x)).toBeLessThanOrEqual(1);
    await shot(page, "usage");
    await frame.getByRole("button", { name: "30 天" }).click();
    await frame.getByRole("button", { name: "费用", exact: true }).click();
    await frame.getByRole("button", { name: "项目", exact: true }).click();
    await expect(frame.getByRole("row", { name: /mobile-app/ })).toBeVisible();
    await shot(page, "usage-cost");
    await frame.locator(".column").last().hover();
    await expect(frame.locator(".tooltip")).toContainText("估算费用");
    // 有价格的只是一部分时说明金额不完整。
    await expect(frame.locator(".tooltip-row").filter({ hasText: "Pi" })).toContainText("没有价格");
    await expect(frame.locator(".tooltip")).toContainText(/\d 次请求没有价格，未计入/);
    await expect(frame.locator(".column").last()).toHaveAccessibleName(/\$[\d.]+ \d 次请求没有价格/);
    // 各段填满整根柱子。
    const [bar, top] = await Promise.all([".bar", ".segment"].map(part => frame.locator(".column").last().locator(part).first().boundingBox()));
    expect(top!.y).toBeCloseTo(bar!.y, 0);
    expect(await frame.locator(".column").last().locator(".bar").evaluate(bar => bar.getBoundingClientRect().bottom - bar.lastElementChild!.getBoundingClientRect().bottom)).toBeLessThan(1);
    await shot(page, "usage-hover");

    // 当天的请求都没有价格时不写成 $0.00，没有请求的日子才是 0。
    await frame.getByRole("button", { name: "全部", exact: true }).click();
    await expect(frame.locator(".column").first()).toHaveAccessibleName(/没有价格$/);
    await expect(frame.locator(".column").nth(1)).toHaveAccessibleName(/\$0\.00$/);
    await frame.locator(".column").first().hover();
    await expect(frame.locator(".tooltip-total")).toContainText("没有价格");
    await shot(page, "usage-unpriced-day");
    await frame.getByRole("button", { name: "30 天" }).click();

    // 在 Tenon 里打开过的会话按 Tenon 的项目算。
    await frame.getByRole("button", { name: "在 Tenon 里" }).click();
    await expect(frame.getByRole("row", { name: /sample/ })).toBeVisible();
    await expect(frame.locator(".scope")).toHaveText("最近 30 天，只算在 Tenon 里的用量。费用是估算，不是账单。");
    await expect(frame.getByRole("row", { name: /mobile-app/ })).toHaveCount(0);
    await frame.getByRole("button", { name: "全部来源" }).click();

    await frame.getByRole("button", { name: "模型", exact: true }).click();
    // 切换深浅不重画，悬停和滚动都不受影响。
    await frame.locator(".chart").evaluate(element => { element.dataset.kept = "yes"; });
    await page.evaluate(() => window.tenon!.setTheme({ appearance: "dark" }));
    await expect(frame.locator("html")).toHaveAttribute("data-appearance", "dark");
    await expect(frame.locator(".chart")).toHaveAttribute("data-kept", "yes");
    await shot(page, "usage-dark");
    const fontSizes = () => frame.locator("body, .choices button, .stat-value, .axis").evaluateAll(elements => elements.map(element => parseFloat(getComputedStyle(element).fontSize)));
    const standard = await fontSizes();
    const changeSize = async (name: string) => {
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await page.getByRole("button", { name: "外观", exact: true }).click();
      await page.getByRole("radio", { name, exact: true }).click();
      await page.getByRole("button", { name: "通用", exact: true }).click();
      await page.getByRole("group").getByRole("button", { name: "用量", exact: true }).click();
      await expect(frame.locator(".stat-value").first()).toBeVisible();
    };
    await changeSize("小");
    await expect.poll(async () => (await fontSizes()).every((size, index) => size < standard[index]!)).toBe(true);
    await shot(page, "usage-small-dark");
    await changeSize("大");
    await expect.poll(async () => (await fontSizes()).every((size, index) => size > standard[index]!)).toBe(true);
    await page.evaluate(() => window.tenon!.setTheme({ appearance: "light" }));
    await language(page, "English");
    if (!await frame.getByText("Estimated cost").isVisible()) await page.getByRole("button", { name: "Usage", exact: true }).click();
    await expect(web(page).getByText("Estimated cost")).toBeVisible();
    for (const name of ["30 days", "Cost", "Model"]) await expect(web(page).getByRole("button", { name, exact: true })).toHaveAttribute("aria-pressed", "true");
    await shot(page, "usage-en");
    expect(await overflow(page)).toBe(0);
    await page.setViewportSize({ width: 640, height: 800 });
    expect(await overflow(page)).toBe(0);
    await web(page).getByRole("button", { name: "Computer", exact: true }).click();
    await expect(web(page).getByRole("table").getByRole("img", { name: "This computer" })).toHaveAttribute("title", "This computer");
    await shot(page, "usage-narrow-en");
    // 640px 时明细可能完整放得下，继续缩窄以验证首列固定。
    await page.setViewportSize({ width: 460, height: 800 });
    const fixedColumn = await web(page).locator(".table-scroll").evaluate(scroller => {
      const cell = scroller.querySelector("tbody th")!;
      const left = cell.getBoundingClientRect().left;
      scroller.scrollLeft = scroller.scrollWidth;
      return {
        scrolled: scroller.scrollLeft,
        offset: cell.getBoundingClientRect().left - left,
        sameBackground: getComputedStyle(cell).backgroundColor === getComputedStyle(scroller.parentElement!).backgroundColor,
      };
    });
    expect(fixedColumn.scrolled).toBeGreaterThan(0);
    expect(fixedColumn.offset).toBeCloseTo(0, 0);
    expect(fixedColumn.sameBackground).toBe(true);
    const dates = await web(page).locator(".axis > span > span:visible").evaluateAll(elements => elements.map(el => el.getBoundingClientRect().toJSON() as DOMRect));
    expect(dates.length).toBeGreaterThan(1);
    expect(dates.every((date, index) => index === 0 || dates[index - 1]!.right <= date.left)).toBe(true);
  });
});

test("没有价格数据时，费用趋势只说明没有价格", async () => {
  await run(home => prepare(home, false), { claude: "c1" }, async page => {
    await page.getByRole("group").getByRole("button", { name: "用量", exact: true }).click();
    const frame = web(page);
    await expect(frame.locator(".column").first()).toBeVisible();
    await frame.getByRole("button", { name: "费用", exact: true }).click();
    await expect(frame.locator(".column")).toHaveCount(0);
    await expect(frame.getByRole("region", { name: "每日趋势" })).toContainText("没有价格");
    await expect(frame.getByText("$")).toHaveCount(0);
    await shot(page, "usage-no-price");
  });
});
