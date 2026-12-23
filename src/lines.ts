// 流式逐行读取，只交出含有关键字的行。大部分行与用量无关，不必转成文字和解析。
import { createReadStream } from "node:fs";
import { createZstdDecompress } from "node:zlib";

function chunks(path: string): AsyncIterable<Buffer> {
  const source = createReadStream(path, { highWaterMark: 1 << 20 });
  // Codex 会把旧会话压缩成 .zst。
  if (!path.endsWith(".zst")) return source;
  const output = createZstdDecompress();
  source.on("error", error => output.destroy(error));
  output.on("close", () => source.destroy());
  return source.pipe(output);
}

export async function eachLine(path: string, words: string[], accept: (line: string) => void) {
  const wanted = words.map(word => Buffer.from(word));
  const visit = (line: Buffer) => {
    if (wanted.some(word => line.includes(word))) accept(line.toString());
  };
  let rest: Buffer[] = [];
  for await (const chunk of chunks(path)) {
    let from = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, from)) {
      const piece = chunk.subarray(from, end);
      visit(rest.length ? Buffer.concat([...rest, piece]) : piece);
      rest = [];
      from = end + 1;
    }
    if (from < chunk.length) rest.push(chunk.subarray(from));
  }
  if (rest.length) visit(Buffer.concat(rest));
}
