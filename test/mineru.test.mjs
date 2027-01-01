import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeServer } from '../server.mjs';
import { cleanLatex, parseMiddle, readPageObjects } from '../legacy/mineru.mjs';

test('cleanLatex 折叠数字伪影空格，不动 LaTeX 结构', () => {
  assert.equal(cleanLatex('0 . 3 6 8'), '0.368');
  // 只清数字伪影；`- 0.5` 这类符号旁空格在 LaTeX 里渲染等价，不必清
  assert.equal(cleanLatex('1 . 1 5 4 e ^ {- 0 . 5 t}'), '1.154 e ^ {- 0.5 t}');
  assert.equal(cleanLatex('\\frac {z}{z - 1} \\Phi (z)'), '\\frac {z}{z - 1} \\Phi (z)');
  assert.throws(() => cleanLatex(42), /不是文本/);
});

const MIDDLE = {
  pages: [
    { page_idx: 0, blocks: [
      { type: 'equation', bbox: [0.1, 0.2, 0.6, 0.3], content: 'C (z) = 0 . 3 6 8' },
      { type: 'text', bbox: [0.1, 0.05, 0.6, 0.1], content: [{ type: 'text', content: '正文' }] },
      { type: 'page_number', bbox: [0.9, 0.95, 0.95, 0.97], content: [{ type: 'text', content: '352' }] }
    ] },
    { page_idx: 1, blocks: [
      { type: 'chart', bbox: [0.2, 0.1, 0.7, 0.4], content: [
        { type: 'chart_body', bbox: [0.2, 0.1, 0.7, 0.4], image_path: 'images/page_1_chart_1.jpg', content: '' }
      ] }
    ] }
  ]
};

test('parseMiddle 只保留公式/图表块并清洗 LaTeX，页码按 firstPage 偏移', () => {
  const [first, second] = parseMiddle(MIDDLE, { firstPage: 361 });
  assert.equal(first.page, 361);
  assert.deepEqual(first.blocks, [{ kind: 'equation', bbox: [0.1, 0.2, 0.6, 0.3], latex: 'C (z) = 0.368' }]);
  assert.deepEqual(second.blocks, [{ kind: 'chart', bbox: [0.2, 0.1, 0.7, 0.4], image: 'page_1_chart_1.jpg' }]);
  assert.throws(() => parseMiddle({ pages: [] }), /pages/);
  assert.throws(() => parseMiddle({ pages: [{ page_idx: 3, blocks: [] }] }), /page_idx/);
  assert.throws(() => parseMiddle({ pages: [{ page_idx: 0, blocks: [{ type: 'equation', bbox: [0, 0, 2, 1], content: 'x' }] }] }), /bbox 无效/);
});

test('HTTP: /objects 有数据返回块、无数据空块、损坏缓存 loud 500、资产路由与穿越拒绝', { timeout: 10000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'kf-mineru-'));
  const id = randomUUID(), plain = randomUUID();
  const sha = 'e'.repeat(64);
  await mkdir(join(directory, 'mineru', sha, 'assets'), { recursive: true });
  await writeFile(join(directory, 'mineru', sha, '1.json'),
    JSON.stringify({ page: 1, blocks: [{ kind: 'equation', bbox: [0.1, 0.2, 0.6, 0.3], latex: 'G (z)' }] }));
  await writeFile(join(directory, 'mineru', sha, '3.json'), '{ 损坏');
  await writeFile(join(directory, 'mineru', sha, 'assets', 'page_1_chart_1.jpg'), Buffer.from('fakejpeg'));
  for (const key of [id, plain]) {
    await mkdir(join(directory, key));
    await copyFile(new URL('../public/selection-sort.pdf', import.meta.url), join(directory, key, 'source.pdf'));
  }
  await writeFile(join(directory, id, 'meta.json'), JSON.stringify({
    id, name: '增强教材.pdf', ext: '.pdf', kind: 'pdf', sha256: sha, pages: ['a', 'b', 'c']
  }));
  await writeFile(join(directory, plain, 'meta.json'), JSON.stringify({
    id: plain, name: '普通.pdf', ext: '.pdf', kind: 'pdf', pages: ['x']
  }));
  const server = await makeServer({ directory, aiEnabled: false,
    async renderPage() { return Buffer.from('jpeg'); } });
  server.listen(0, '127.0.0.1');
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/media/';

  const hit = await (await fetch(base + id + '/objects?n=1')).json();
  assert.deepEqual(hit, { page: 1, blocks: [{ kind: 'equation', bbox: [0.1, 0.2, 0.6, 0.3], latex: 'G (z)' }] });
  assert.deepEqual(await (await fetch(base + id + '/objects?n=2')).json(), { page: 2, blocks: [] });
  assert.equal((await fetch(base + id + '/objects?n=9')).status, 404);
  assert.equal((await fetch(base + id + '/objects?n=3')).status, 500, '损坏的增强缓存必须暴露');
  // 无 sha 的资料：常态空块
  assert.deepEqual(await (await fetch(base + plain + '/objects?n=1')).json(), { page: 1, blocks: [] });
  // 资产路由：正常取图 + 穿越路径不匹配（404）且不泄漏文件
  const asset = await fetch(base + id + '/mineru/page_1_chart_1.jpg');
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type'), /image\/jpeg/);
  assert.equal((await fetch(base + id + '/mineru/../../secret.jpg')).status, 404);
  assert.equal((await fetch(base + id + '/mineru/missing.jpg')).status, 404);
  // summary 带 enhanced 标记
  const library = await (await fetch('http://127.0.0.1:' + server.address().port + '/api/library')).json();
  const flags = Object.fromEntries(library.items.map(item => [item.id, item.enhanced]));
  assert.equal(flags[id], true);
  assert.equal(flags[plain], false);
});

test('readPageObjects 直读：无效页码 404、无 sha 空块', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'kf-mineru2-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 3 }));
  const item = { kind: 'pdf', pages: [''], sha256: 'f'.repeat(64) };
  await assert.rejects(() => readPageObjects(directory, item, 0), /页码无效/);
  assert.deepEqual(await readPageObjects(directory, { kind: 'pdf', pages: [''], sha256: 'short' }, 1),
    { page: 1, blocks: [] });
});
