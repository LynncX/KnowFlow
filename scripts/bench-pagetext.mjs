import assert from 'node:assert/strict';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { makeServer } from '../server.mjs';

// 基准：/text 端点（文字层几何）的延迟与字节量。与 bench-pdf.mjs 同风格：
// 预热后测量多次完整请求的中位数与 P95。--before 无意义，此端点为新增。
const PAGES = Number(process.argv[2]) || 50;
const LINES = 40; // 模拟教材正文页每行 OCR
const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

const directory = await mkdtemp(join(tmpdir(), 'kf-pagetext-bench-'));
const id = randomUUID(), sha = 'd'.repeat(64);
await mkdir(join(directory, 'ocr', sha), { recursive: true });
for (let page = 1; page <= PAGES; page++) {
  const rows = ['level\tpage\tblock\tpar\tline\tword\tx\ty\tw\th\tconf\ttext',
    `1\t${page}\t0\t0\t0\t0\t0\t0\t1000\t1400\t-1`];
  for (let i = 0; i < LINES; i++) {
    rows.push(`5\t${page}\t1\t${i}\t1\t1\t80\t${60 + i * 46}\t840\t38\t${88 + (i % 10)}\t第${page}页第${i}行测试文本内容`);
  }
  await writeFile(join(directory, 'ocr', sha, page + '.tsv'), rows.join('\n') + '\n');
}
await mkdir(join(directory, id));
await copyFile(new URL('../public/selection-sort.pdf', import.meta.url), join(directory, id, 'source.pdf'));
await writeFile(join(directory, id, 'meta.json'), JSON.stringify({
  id, name: 'bench.pdf', ext: '.pdf', kind: 'pdf', sha256: sha, pages: Array(PAGES).fill('')
}));
const server = await makeServer({ directory, aiEnabled: false });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = 'http://127.0.0.1:' + server.address().port + '/api/media/' + id + '/text?n=';
try {
  const timings = [], bytes = [];
  for (let round = -5; round < 31; round++) {
    const page = 1 + Math.abs(round) % PAGES;
    const start = process.hrtime.bigint();
    const res = await fetch(url + page);
    const body = await res.text();
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    if (round >= 0) { assert.equal(res.status, 200); timings.push(ms); bytes.push(Buffer.byteLength(body)); }
  }
  const sorted = [...timings].sort((a, b) => a - b);
  console.log(`pages=${PAGES} lines=${LINES} 中位数 ${median(timings).toFixed(2)} ms ` +
    `P95 ${sorted[Math.floor(sorted.length * 0.95)].toFixed(2)} ms 首屏字节中位数 ${median(bytes)}`);
} finally {
  server.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 4 });
}
