import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { makeServer } from '../server.mjs';

test('HTTP: PDF 预览和问答复用原页，规划独立缩图，同名资料及删除中的转换隔离', { timeout: 10000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'kf-page-http-'));
  const id = randomUUID(), other = randomUUID();
  const calls = [], images = [];
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  let server;
  t.after(async () => {
    release.resolve();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  // A scan with a completed but blank OCR result still needs an image for planning.
  const sha256 = 'a'.repeat(64), ocr = join(directory, 'ocr', sha256);
  await mkdir(ocr, { recursive: true });
  await writeFile(join(ocr, '1.tsv'), 'header\n1\t1\t0\t0\t0\t0\t0\t0\t100\t100\t-1\t');
  for (const key of [id, other]) {
    const dir = join(directory, key);
    await mkdir(dir);
    await copyFile(new URL('../public/selection-sort.pdf', import.meta.url), join(dir, 'source.pdf'));
    await writeFile(join(dir, 'meta.json'), JSON.stringify({
      id: key, name: '同名课件.pdf', ext: '.pdf', kind: 'pdf', sha256, pages: ['', '这里是正常的第二页文字']
    }));
  }
  server = await makeServer({
    directory, aiEnabled: true,
    async renderPage(file, page, size) {
      const key = [basename(dirname(file)), page, size].join('/');
      calls.push(key);
      if (page === 2) {
        started.resolve();
        await release.promise;
      }
      return Buffer.from(key);
    },
    async complete(_, content, validate) {
      const url = content.find(block => block.type === 'image_url').image_url.url;
      images.push(Buffer.from(url.split(',')[1], 'base64').toString());
      return validate({ answer: '已核对', steps: [], note: '暂无推荐' });
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const preview = (key, page = 1) => fetch(base + 'media/' + key + '/page?n=' + page);
  async function post(path, body) {
    const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body) });
    assert.equal(res.status, 200);
    return res.json();
  }
  const first = await preview(id);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  assert.equal(first.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(calls, [id + '/1/1400']);
  assert.equal(await first.text(), id + '/1/1400');
  await post('ask', { id, page: 1, question: '本页讲什么？' });
  for (let i = 0; i < 2; i++) await post('plan', { ids: [id], goal: '排序' });
  assert.deepEqual(images, [id + '/1/1400', id + '/1/950', id + '/1/950']);
  assert.equal(await (await preview(other)).text(), other + '/1/1400');
  assert.deepEqual(calls, [id + '/1/1400', id + '/1/950', other + '/1/1400']);

  const pending = preview(id, 2);
  assert.equal(await Promise.race([started.promise, pending]), undefined, '第 2 页应该进入转换任务');
  const deleted = await fetch(base + 'media/' + id, { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  release.resolve();
  assert.equal((await pending).status, 410);
  assert.equal((await preview(id)).status, 404);
  assert.equal((await preview(id, 2)).status, 404);
  assert.equal(await (await preview(other)).text(), other + '/1/1400');
  assert.equal(calls.length, 4);
});
