import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createPageCache } from '../legacy/page-cache.mjs';

const lesson = { id: 'a', name: '学习.pdf', kind: 'pdf', pages: ['', '', ''] };
async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'kf-pages-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pathOf = item => join(dir, item.id + '.pdf');
  await writeFile(pathOf(lesson), 'a');
  const calls = [];
  const cache = createPageCache({ pathOf, isCurrent: () => true,
    render: async (file, page, size) => {
      calls.push([file, page, size]);
      return Buffer.from([page, page]);
    }, ...options });
  return { ...cache, path: pathOf(lesson), calls };
}

test('连续 11 次与并发 5 次分别只转一次，页码和尺寸独立，命中也检查原件', async t => {
  const cache = await fixture(t);
  for (let i = 0; i < 11; i++) assert.deepEqual(await cache.get(lesson, 1), Buffer.from([1, 1]));
  assert.equal(cache.calls.length, 1);
  cache.invalidate(lesson.id);
  await Promise.all(Array.from({ length: 5 }, () => cache.get(lesson, 1, 1400)));
  assert.equal(cache.calls.length, 2);
  await cache.get(lesson, 2);
  await cache.get(lesson, 1, 950);
  assert.equal(cache.calls.length, 4);
  await writeFile(cache.path, 'updated');
  await cache.get(lesson, 1);
  assert.equal(cache.calls.length, 5);
  await rm(cache.path);
  await assert.rejects(cache.get(lesson, 1), { status: 410 });
  await assert.rejects(cache.get(lesson, 0), { status: 404 });
});

test('缓存按字节淘汰最近最少使用项，单张超限和零容量不缓存', async t => {
  const cache = await fixture(t, { maxBytes: 4 });
  for (const page of [1, 2, 1, 3, 1, 2]) await cache.get(lesson, page);
  assert.deepEqual(cache.calls.map(([, page]) => page), [1, 2, 3, 2]);
  for (const maxBytes of [0, 1]) {
    const tiny = await fixture(t, { maxBytes });
    await tiny.get(lesson, 1);
    await tiny.get(lesson, 1);
    assert.equal(tiny.calls.length, 2);
  }
});

test('异常和空结果都允许下次重试', async t => {
  let calls = 0;
  const cache = await fixture(t, { render: async () => {
    if (++calls === 1) throw new Error('一次转换失败');
    return Buffer.from(calls === 2 ? '' : 'image');
  } });
  await assert.rejects(cache.get(lesson, 1), /转换失败/);
  assert.equal((await cache.get(lesson, 1)).length, 0);
  assert.equal((await cache.get(lesson, 1)).toString(), 'image');
  await cache.get(lesson, 1);
  assert.equal(calls, 3);
});

test('在途任务被废弃时不会覆盖新结果，转换期间替换原件也不会回填', async t => {
  for (const replace of [false, true]) {
    const started = Promise.withResolvers(), done = Promise.withResolvers();
    let calls = 0;
    const cache = await fixture(t, { render: async () => {
      if (++calls > 1) return Buffer.from('new');
      started.resolve();
      await done.promise;
      return Buffer.from('old');
    } });
    const old = cache.get(lesson, 1);
    await started.promise;
    if (replace) await writeFile(cache.path, 'changed');
    else cache.invalidate(lesson.id);
    assert.equal((await cache.get(lesson, 1)).toString(), 'new');
    done.resolve();
    await assert.rejects(old, { status: 410 });
    assert.equal((await cache.get(lesson, 1)).toString(), 'new');
    assert.equal(calls, 2);
  }
});
