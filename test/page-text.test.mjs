import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeServer } from '../server.mjs';

const TSV = [
  'level\tpage\tblock\tpar\tline\tword\tx\ty\tw\th\tconf\ttext',
  '1\t1\t0\t0\t0\t0\t0\t0\t1000\t1400\t-1',
  '5\t1\t1\t1\t1\t1\t100\t200\t600\t40\t95\t零阶保持器',
  '5\t1\t1\t1\t2\t1\t100\t260\t600\t40\t32\t模糊片段',
].join('\n');

test('HTTP: /text 返回扫描页 OCR 几何，原生文字页与越界页明确区分', { timeout: 10000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'kf-page-text-'));
  const id = randomUUID();
  const sha256 = 'b'.repeat(64), ocr = join(directory, 'ocr', sha256);
  await mkdir(ocr, { recursive: true });
  await writeFile(join(ocr, '1.tsv'), TSV);
  await mkdir(join(directory, id));
  await copyFile(new URL('../public/selection-sort.pdf', import.meta.url), join(directory, id, 'source.pdf'));
  // pages[0] 为空（扫描页，走 OCR 文字层）；pages[1] 有原生文字。
  await writeFile(join(directory, id, 'meta.json'), JSON.stringify({
    id, name: '扫描教材.pdf', ext: '.pdf', kind: 'pdf', sha256,
    pages: ['', '第二页原生文字内容足够多以避免 OCR']
  }));
  const server = await makeServer({ directory, aiEnabled: false,
    async renderPage() { return Buffer.from('jpeg-bytes'); } });
  server.listen(0, '127.0.0.1');
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/media/' + id + '/text?n=';

  const scanned = await fetch(base + '1');
  assert.equal(scanned.status, 200);
  const geometry = await scanned.json();
  assert.equal(geometry.page, 1);
  assert.equal(geometry.width, 1000);
  assert.equal(geometry.height, 1400);
  assert.deepEqual(geometry.lines.map(line => [line.text, line.bbox, line.ocrConfidence]), [
    ['零阶保持器', [100, 200, 700, 240], 95],
    ['模糊片段', [100, 260, 700, 300], 32]
  ]);

  const native = await fetch(base + '2');
  assert.equal(native.status, 200);
  assert.deepEqual(await native.json(), { page: 2, native: true, lines: [] });

  assert.equal((await fetch(base + '0')).status, 404);
  assert.equal((await fetch(base + '99')).status, 404);
  assert.equal((await fetch(base + 'abc')).status, 404);
});
