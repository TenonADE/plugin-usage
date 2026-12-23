# plugin-usage

Tenon 的“用量”插件。在桌面端左侧图标栏打开整页，汇总这台电脑上各个助手的 token 用量和估算费用。打开时才启动，不注入工具或说明。

## 功能

- 今天、7 天、30 天或全部，按小时、天或周显示趋势。全部超过 92 天时按周显示。
- 按助手、模型和项目分组，列出请求数、输入、缓存命中、写入缓存、输出和费用。
- 区分“在 Tenon 里”和“Tenon 之外”。前者指用 Tenon 打开过的会话，按会话区分，不按单次请求。
- 首次扫描显示进度，可以取消，已读完的结果保留。之后只重读有变化的文件。

## 怎样避免重复

1. 以各助手自己的本机记录为准，它最完整，也包含 Tenon 之外的。
2. 续接和分叉会把旧请求抄进新文件。每次请求有固定的标识，同一标识只存一次：Claude、Codex 和 Pi 用请求或回复 ID，没有时用会话、时间和累计数；agy 用时间、步骤和 token 数；Grok 用轮次结束时间、模型和 token 数。
3. Tenon 自己的用量记录只用于本机找不到原始记录的会话，例如助手在另一台电脑上运行的任务。会话两边都有时，只把它标为“在 Tenon 里”，并采用 Tenon 的项目。

助手清理旧记录后，已经统计的结果仍然保留。

## 费用

- 默认不联网。点“更新价格”时从 [models.dev](https://models.dev) 下载一次公开价格并缓存，不上传任何内容。
- 只采用模型厂商自己的报价，按输入、缓存命中、写入缓存和输出分别计算，包含长上下文的分档价。
- Pi 和 Grok 自己给出费用时用它们的数字。
- 找不到价格时显示“没有价格”，不计入合计。
- 费用是按公开价格的估算，使用订阅时并不会按这个金额付费。

## 数据

结果存在插件数据目录的 `usage.db`，只有时间、模型、目录、token 数和 ID，不含对话内容。只读取各助手的目录，不写入。记录位置与[“请求”插件](../requests/README.md#能看到什么)相同。

## 结构

- `src/main.ts`：插件进程，处理协议消息。
- `src/scanner.ts`、`src/readers.ts`、`src/lines.ts`：扫描，五种助手各自的读取。
- `src/store.ts`：缓存和去重。
- `src/prices.ts`、`src/report.ts`：价格和汇总。
- `src/messages.ts`：网页和进程之间的消息。
- `src/ui/`：页面。

## 开发

用 Node 24 和 pnpm，按 `protocol/`、`daemon/`、`desktop/`、`plugins/usage/` 并排检出，先构建协议。

```sh
pnpm install
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

构建结果在 `package/`，随 daemon 发行。端到端测试使用同级已构建的 desktop，以及用 `pnpm build:bundled` 构建的 daemon。它在临时目录里运行，记录都是自编的，截图写到 `/tmp/tn-w2-usage-plugins/`：

```sh
pnpm e2e
```
