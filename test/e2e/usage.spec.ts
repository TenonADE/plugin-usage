import { execFileSync } from "node:child_process";
import { appendFileSync, closeSync, constants, mkdirSync, openSync, unlinkSync, writeFileSync } from "node:fs";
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
    message: { model: "claude-opus-demo", usage: { input_tokens: (900 + index % 6 * 530) * size, cache_read_input_tokens: (52_000 + (index % 7) * 3_000) * size, cache_creation_input_tokens: 4000 * size, output_tokens: 1500 * size } } })));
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

const open = async (page: Page) => {
  await page.getByRole("group").getByRole("button", { name: "用量", exact: true }).click();
  const frame = web(page);
  await expect(frame.locator(".updated")).toContainText("已汇总 1/1 台");
  await expect(frame.getByRole("row", { name: /claude/i })).toBeVisible();
  return frame;
};

test("首次扫描显示读取进度，重新打开先显示上次用量，后台更新保留滚动和浮层", async () => {
  await run(prepare, { claude: "c1" }, async (page, home) => {
    const toggle = page.getByRole("group").getByRole("button", { name: "用量", exact: true });
    const frame = web(page);
    const total = frame.locator(".metric.requests .metric-val");
    const dir = join(home, ".claude/projects/-demo");
    const blocked = async (file: string, check: () => Promise<void>) => {
      const pipe = join(dir, file);
      execFileSync("mkfifo", [pipe]);
      let writer: number | undefined;
      try {
        await toggle.click();
        // 读端打开才接通写端，检查期间扫描一定还没结束。
        await expect.poll(() => {
          try { writer = openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENXIO") throw error; }
          return writer;
        }).toBeDefined();
        await check();
      } finally {
        if (writer !== undefined) closeSync(writer);
        unlinkSync(pipe);
      }
    };
    await blocked("first.jsonl", async () => {
      await expect(frame.locator(".scanline")).toContainText("正在扫描");
      await expect(frame.locator("#content")).toContainText("正在读取");
      await expect(frame.locator(".summary, .metric")).toHaveCount(0);
      const all = frame.getByRole("button", { name: "全部", exact: true });
      await all.click();
      await expect(all).toHaveAttribute("aria-pressed", "true");
      await frame.getByRole("button", { name: "全部 Agent", exact: true }).click();
      await expect(frame.locator(".pop-harness")).toBeVisible();
      await page.keyboard.press("Escape");
    });
    const before = await total.innerText();
    await toggle.click();
    await expect(total).toHaveCount(0);
    writeFileSync(join(dir, "extra.jsonl"), JSON.stringify({
      type: "assistant", requestId: "extra", sessionId: "extra", timestamp: new Date().toISOString(),
      message: { model: "demo", usage: { input_tokens: 123 } },
    }) + "\n");
    const scroll = frame.locator("#scroll");
    const stamp = frame.locator(".stamp");
    // 保留真实的本机通道，稍后模拟另一台电脑还在连接。
    const peer = await page.evaluateHandle(() => {
      const post = MessagePort.prototype.postMessage;
      let publish: (status: string) => void;
      MessagePort.prototype.postMessage = function (message, ...args: []) {
        if (message?.type === "hosts" && message.hosts[0]?.status === "ready") {
          MessagePort.prototype.postMessage = post;
          publish = status => this.postMessage({ type: "hosts", hosts: [...message.hosts, { id: "peer", name: "慢电脑", icon: "", status }] });
        }
        return post.call(this, message, ...args);
      };
      return (status: string) => publish(status);
    });
    await blocked("next.jsonl", async () => {
      await expect(total).toHaveText(before);
      await expect(stamp).toHaveText("正在扫描…");
      await expect(frame.locator("#top").getByRole("button", { name: "取消" })).toBeEnabled();
      await expect(frame.locator(".scanline")).toHaveCount(0);
      await scroll.evaluate(el => { el.scrollTop = 120; });
      await frame.locator(".refresh-trigger").click();
      await expect(frame.locator(".pop-interval")).toBeVisible();
    });
    await expect(stamp).toContainText("更新");
    await expect(frame.locator(".pop-interval")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(total).toHaveText(String(Number(before) + 1));
    expect(await scroll.evaluate(el => el.scrollTop)).toBe(120);

    await peer.evaluate(publish => publish("opening"));
    await expect(frame.locator(".updated")).toContainText("已汇总 1/2 台");
    await frame.locator(".updated").click();
    await frame.locator('#menu [data-value="host"]').click();
    await frame.locator('#menu [data-value="peer"]').click();
    await expect(frame.locator("#content")).toContainText("正在读取");
    await expect(frame.locator(".summary")).toHaveCount(0);
    await peer.evaluate(publish => publish("offline"));
    await expect(frame.locator(".stats-head .hero-value")).toHaveText("0今日 Token");
    await expect(frame.locator("#content")).toContainText("这段时间没有用量");
  });
});

test("总览、缓存、切换指标与日期、项目和来源筛选、完整明细、深浅及英文", async () => {
  await run(prepare, { claude: "c1" }, async page => {
    await page.setViewportSize({ width: 1280, height: 920 });
    const frame = await open(page);
    const button = (name: string) => frame.getByRole("button", { name, exact: true });
    await expect(frame.locator(".metrics .metric")).toHaveCount(3);
    await expect(frame.locator(".metric.tokens .metric-val")).toHaveText(/^[\d.]+M$/);
    await expect(frame.locator(".metric.tokens")).toHaveAttribute("aria-pressed", "true");
    const checkCanvas = async () => {
      for (const selector of ["html", "body"]) {
        await expect(frame.locator(selector)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      }
    };
    await checkCanvas();
    await expect(frame.locator(".week-hit")).toHaveCount(7);
    await expect(frame.locator(".column")).toHaveCount(7);
    await expect(frame.locator(".cells button")).toHaveCount(365);
    await expect(frame.locator(".hour-bar")).toHaveCount(24);
    // 活跃日历的格子是正方形，只标周二、周四、周六，文字对齐所在行的中线。
    const calendar = () => frame.locator(".activity").evaluate(el => {
      const middle = (rect: DOMRect) => rect.top + rect.height / 2;
      const rows = el.querySelectorAll(".cells>div:nth-child(2)>*");
      const labels = [...el.querySelectorAll(".weekdays span")].flatMap((span, row) => {
        if (!span.textContent) return [];
        const text = document.createRange();
        text.selectNodeContents(span);
        return [{ name: span.textContent, offset: Math.abs(middle(text.getBoundingClientRect()) - middle(rows[row]!.getBoundingClientRect())) }];
      });
      const skew = Math.max(...[...el.querySelectorAll(".cells button, .scale i")].map(cell => {
        const { width, height } = cell.getBoundingClientRect();
        return Math.abs(width - height);
      }));
      return { skew, names: labels.map(label => label.name), offset: Math.max(...labels.map(label => label.offset)) };
    });
    const checkCalendar = async () => {
      const { skew, names, offset } = await calendar();
      expect(skew).toBeLessThanOrEqual(0.5);
      expect(names).toEqual(["周二", "周四", "周六"]);
      expect(offset).toBeLessThanOrEqual(1);
    };
    await checkCalendar();
    await expect(frame.getByRole("row", { name: /Pi/ })).toContainText("没有价格");
    await expect(frame.locator(".metrics")).not.toContainText(/[万亿]/);
    await expect(frame.getByText(/Agent 额度|导出/)).toHaveCount(0);
    const selected = await frame.locator(".metric.tokens").evaluate(el => ({
      edge: getComputedStyle(el).boxShadow, radius: parseFloat(getComputedStyle(el).borderRadius),
      card: getComputedStyle(el).backgroundColor,
      dates: getComputedStyle(document.querySelector(".periods")!).backgroundColor,
      active: getComputedStyle(document.querySelector(".periods [aria-pressed=true]")!).backgroundColor,
    }));
    expect(selected.edge).toMatch(/4px 0px 0px.*inset|inset.*4px 0px 0px/);
    // 细边是 1px 外扩阴影，顶部亮线是 1px 内阴影；选中的卡片在此之上保留左侧蓝边。
    const ring = /0px 0px 0px 1px(?! inset)/;
    expect(selected.edge).toMatch(ring);
    const plain = await frame.locator(".metric.requests").evaluate(el => getComputedStyle(el).boxShadow);
    expect(plain).toMatch(ring);
    expect(plain).toMatch(/0px 1px 0px 0px inset/);
    expect(plain).not.toContain("4px 0px 0px");
    expect(selected.radius).toBeGreaterThan(0);
    expect(selected.dates).toBe(selected.card);
    expect(selected.active).not.toBe(selected.dates);
    const title = (await page.getByRole("heading", { name: "用量", exact: true }).boundingBox())!;
    expect(Math.abs((await frame.locator(".summary").boundingBox())!.x - title.x)).toBeLessThanOrEqual(1);
    await shot(page, "usage");
    const toolbar = frame.locator(".settings-bar .toolbar");
    const scroll = frame.locator("#scroll");
    await expect(toolbar).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    const edges = async () => {
      const bar = (await toolbar.boundingBox())!, card = (await frame.locator(".summary").boundingBox())!;
      return [card.x - bar.x, bar.x + bar.width - card.x - card.width];
    };
    expect(await edges()).toEqual([0, 0]);
    await scroll.evaluate(el => { el.scrollTop = 240; });
    await expect(toolbar).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    // 吸顶的底左右都盖过卡片的 1px 外边，且不产生横向滚动。
    for (const extra of await edges()) expect(extra).toBeGreaterThan(1);
    expect(await overflow(page)).toBe(0);
    expect(await scroll.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    await scroll.evaluate(el => { el.scrollTop = 0; });
    await expect(toolbar).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await frame.locator(".week-hit").nth(3).click();
    await expect(frame.locator(".pick-day")).toHaveCount(7);
    await expect(frame.locator(".cache-stats")).toContainText("写入缓存");
    await frame.locator(".pick-day").nth(2).click();
    await expect(frame.locator(".pick-day").nth(2)).toHaveAttribute("aria-pressed", "true");
    await shot(page, "usage-cache");
    await frame.locator(".cache-go").click();
    await expect(frame.locator(".column")).toHaveCount(24);
    await shot(page, "usage-day");
    await frame.locator(".refresh-trigger").click();
    await button("不刷新").click();
    await button("返回").click();
    await expect(frame.locator(".refresh-trigger")).toHaveText("不刷新");
    await expect(button("7 天")).toHaveAttribute("aria-pressed", "true");
    await expect(frame.getByRole("heading", { name: "每日用量" })).toBeVisible();
    await expect(frame.locator(".column")).toHaveCount(7);
    await button("30 天").click();
    await button("费用").click();
    await button("项目").click();
    await expect(frame.locator(".column")).toHaveCount(30);
    await expect(frame.getByRole("row", { name: /mobile-app/ })).toBeVisible();
    await expect(frame.getByRole("heading", { name: "每日费用" })).toBeVisible();
    await shot(page, "usage-cost");
    const partial = frame.locator(".column").nth(20);
    await partial.hover();
    await expect(frame.locator("#hint")).toContainText("没有价格");
    await expect(frame.locator("#hint")).toContainText(/次请求没有价格，未计入/);
    await expect(partial).toHaveAccessibleName(/\$[\d.]+ \d 次请求没有价格/);
    await shot(page, "usage-hover");
    await button("全部").click();
    await expect(frame.locator(".column").first()).toHaveAccessibleName(/没有价格$/);
    await expect(frame.locator(".column").nth(1)).toHaveAccessibleName(/\$0\.00$/);
    await frame.locator(".column").first().hover();
    await expect(frame.locator("#hint")).toContainText("没有价格");
    await button("30 天").click();
    await button("请求数").click();
    await expect(frame.getByRole("heading", { name: "每日请求数" })).toBeVisible();
    await frame.getByRole("row", { name: /mobile-app/ }).getByRole("button").click();
    await expect(frame.locator(".filter-tag")).toContainText("mobile-app");
    await expect(frame.locator(".legend")).toHaveCount(1);
    await frame.locator(".column").nth(15).click();
    await expect(frame.locator(".column")).toHaveCount(24);
    await expect(frame.locator(".filter-tag")).toContainText("mobile-app");
    await button("返回").click();
    await frame.locator(".filter-tag").click();
    await frame.locator('[data-value="origin"].trigger').click();
    await button("在 Tenon 里").click();
    await expect(frame.getByRole("row", { name: /sample/ })).toBeVisible();
    await expect(frame.getByRole("row", { name: /mobile-app/ })).toHaveCount(0);
    await frame.locator('[data-value="origin"].trigger').click();
    await button("全部来源").click();
    await button("查看完整明细").click();
    await expect(frame.locator("tbody tr").first()).toBeVisible();
    const sort = frame.locator("thead").getByRole("button", { name: "估算费用" });
    await sort.click();
    await expect(frame.locator("thead th[aria-sort]")).toHaveAttribute("aria-sort", "descending");
    await sort.click();
    await expect(frame.locator("thead th[aria-sort]")).toHaveAttribute("aria-sort", "ascending");
    await shot(page, "usage-details");
    await button("返回总览").click();
    await button("模型").click();
    await frame.locator(".chart").evaluate(el => { el.dataset.kept = "yes"; });
    await page.evaluate(() => window.tenon!.setTheme({ appearance: "dark" }));
    await expect(frame.locator("html")).toHaveAttribute("data-appearance", "dark");
    await expect(frame.locator(".chart")).toHaveAttribute("data-kept", "yes");
    await checkCanvas();
    await shot(page, "usage-dark");
    const fontSizes = () => frame.locator("body, .periods [aria-pressed=true], .metric.tokens .metric-val, .guide:first-child span")
      .evaluateAll(elements => elements.map(element => parseFloat(getComputedStyle(element).fontSize)));
    const normal = await fontSizes();
    const changeSize = async (name: string) => {
      await page.getByRole("button", { name: "设置", exact: true }).click();
      await page.getByRole("button", { name: "外观", exact: true }).click();
      await page.getByRole("radio", { name, exact: true }).click();
      await page.getByRole("button", { name: "通用", exact: true }).click();
      await open(page);
    };
    await changeSize("小");
    await expect.poll(async () => (await fontSizes()).every((size, i) => size < normal[i]!)).toBe(true);
    await changeSize("大");
    await expect.poll(async () => (await fontSizes()).every((size, i) => size > normal[i]!)).toBe(true);
    await page.evaluate(() => window.tenon!.setTheme({ appearance: "light" }));
    await language(page, "English");
    if (!await page.getByRole("region", { name: "Usage", exact: true }).isVisible()) await page.getByRole("button", { name: "Usage", exact: true }).click();
    for (const name of ["30 days", "Requests", "Model"]) await expect(button(name)).toHaveAttribute("aria-pressed", "true");
    await shot(page, "usage-en");
    for (const width of [900, 640, 460]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await overflow(page)).toBe(0);
      await expect(frame.locator(".metrics")).toBeVisible();
      const { skew, names } = await calendar();
      expect(skew).toBeLessThanOrEqual(0.5);
      expect(names).toEqual(["Tue", "Thu", "Sat"]);
    }
    await button("Computer").click();
    // 大字号下最长的英文标签，文字四角都要留在悬停加粗后的内圈里。
    for (const width of [1180, 840]) {
      await page.setViewportSize({ width, height: 760 });
      const clearance = await frame.locator(".donut").evaluate(el => {
        const ring = el.querySelector("svg")!.getBoundingClientRect();
        const cx = ring.left + ring.width / 2, cy = ring.top + ring.height / 2;
        const distances = [...el.querySelectorAll("b, small")].map(label => {
          const text = document.createRange();
          text.selectNodeContents(label);
          const r = text.getBoundingClientRect();
          return Math.hypot(Math.max(cx - r.left, r.right - cx), Math.max(cy - r.top, r.bottom - cy));
        });
        return ring.width * (49 - 18 / 2) / 120 - Math.max(...distances);
      });
      expect(clearance).toBeGreaterThan(0);
    }
    await page.setViewportSize({ width: 460, height: 800 });
    await button("View full breakdown").click();
    await expect(frame.getByRole("table").getByRole("img", { name: "This computer" })).toHaveAttribute("title", "This computer");
    const fixed = await frame.locator(".table-scroll").evaluate(scroller => {
      const cell = scroller.querySelector("tbody th")!;
      const left = cell.getBoundingClientRect().left;
      scroller.scrollLeft = scroller.scrollWidth;
      return { x: scroller.scrollLeft, offset: cell.getBoundingClientRect().left - left,
        bg: getComputedStyle(cell).backgroundColor === getComputedStyle(scroller).backgroundColor };
    });
    expect(fixed.x).toBeGreaterThan(0);
    expect(fixed.offset).toBeCloseTo(0, 0);
    expect(fixed.bg).toBe(true);
    await shot(page, "usage-narrow-en");
  });
});

test("没有价格不以零代替费用，可回到 Token，日期弹层可选单日和长范围", async () => {
  await run(home => prepare(home, false), { claude: "c1" }, async page => {
    const frame = await open(page);
    const button = (name: string) => frame.getByRole("button", { name, exact: true });
    await button("费用").click();
    await expect(frame.locator(".column")).toHaveCount(0);
    await expect(frame.getByRole("heading", { name: "没有价格" })).toBeVisible();
    await expect(frame.getByText("$")).toHaveCount(0);
    await shot(page, "usage-no-price");
    await button("查看 Token 用量").click();
    await button("90 天").click();
    await expect(frame.locator(".column")).toHaveCount(90);
    await button("1 年").click();
    await expect(frame.locator(".column")).toHaveCount(53);
    await frame.locator(".calendar-btn").click();
    await frame.locator(".dates button.current").click();
    await button("应用").click();
    await expect(frame.locator(".column")).toHaveCount(24);
  });
});

test("仅总览自动刷新，不刷新时可手动刷新，返回仍保留设置", async () => {
  await run(prepare, { claude: "c1" }, async (page, home) => {
    const frame = await open(page);
    const trigger = frame.locator(".refresh-trigger");
    const total = frame.locator(".metric.requests .metric-val");
    const count = async () => Number((await total.innerText()).replaceAll(",", ""));
    const before = await count();
    // 单独的原生会话，避免新记录替换同会话中尚未落盘的 Tenon 补录。
    const append = (id: number) => appendFileSync(join(home, ".claude/projects/-demo/new.jsonl"), JSON.stringify({
      type: "assistant", requestId: "new-" + id, sessionId: "new", cwd: "/demo/website", timestamp: new Date().toISOString(),
      message: { model: "claude-opus-demo", usage: { input_tokens: 1700, output_tokens: 200 } },
    }) + "\n");
    await expect(trigger).toHaveText("5 秒");
    await page.setViewportSize({ width: 1280, height: 920 });
    await trigger.click();
    await expect(frame.locator(".pop-interval .option")).toHaveText(["3 秒", "5 秒", "10 秒", "30 秒", "不刷新"]);
    await shot(page, "usage-refresh");
    await trigger.click();
    // 暂时阻塞一个自编记录的读取，保证取消发生在扫描进行中。
    const pipe = join(home, ".claude/projects/-demo/slow.jsonl");
    execFileSync("mkfifo", [pipe]);
    const writer = openSync(pipe, constants.O_RDWR | constants.O_NONBLOCK);
    try {
      await frame.getByRole("button", { name: "立即刷新" }).click();
      await frame.locator(".scanline button").click();
      await expect(trigger).toHaveText("5 秒");
    } finally {
      closeSync(writer);
      unlinkSync(pipe);
    }
    await expect(frame.locator("#progress")).toContainText("扫描未完成，显示上次结果");
    await trigger.click();
    await frame.locator(".pop-interval .option").first().click();
    // 提示条消失会让页面上移，等它收起再悬停。
    await expect(frame.locator("#progress")).not.toContainText("扫描未完成");
    await frame.locator(".week-hit").first().hover();
    append(1);
    await expect.poll(count, { timeout: 7500 }).toBe(before + 1);
    await expect(frame.locator("#hint")).toBeVisible();
    await frame.locator(".all-details").click();
    await expect(trigger).toHaveCount(0);
    append(2);
    await page.waitForTimeout(3400);
    await frame.getByRole("button", { name: "返回总览" }).click();
    expect(await count()).toBe(before + 1);
    await trigger.click();
    await frame.getByRole("button", { name: "不刷新" }).click();
    await page.waitForTimeout(3400);
    expect(await count()).toBe(before + 1);
    await frame.getByRole("button", { name: "立即刷新" }).click();
    await expect.poll(count).toBe(before + 2);
    await page.getByRole("group").getByRole("button", { name: "用量", exact: true }).click();
    await expect(frame.locator(".metric")).toHaveCount(0);
    await open(page);
    await expect(trigger).toHaveText("不刷新");
  });
});
