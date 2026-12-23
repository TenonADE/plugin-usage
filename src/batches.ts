import { gzipSync } from "node:zlib";
import type { RequestRow } from "./store.ts";

// RPC 单帧上限 1 MiB。每批独立压缩，即使不可压缩，转 base64 后也留够帧头空间。
export function* batches(rows: Iterable<RequestRow>) {
  let lines: string[] = [];
  let size = 0;
  const pack = () => gzipSync("[" + lines.join(",") + "]", { level: 1 }).toString("base64");
  for (const row of rows) {
    const line = JSON.stringify(row);
    const bytes = Buffer.byteLength(line) + 1;
    if (bytes > 512 * 1024) throw new Error("Usage record too large");
    if (size + bytes > 512 * 1024) {
      yield pack();
      lines = [];
      size = 0;
    }
    lines.push(line);
    size += bytes;
  }
  if (lines.length) yield pack();
}
