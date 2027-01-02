import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeServer } from '../server.mjs';

async function start(directory) {
  const server = await makeServer({
    directory,
    aiEnabled: false,
    renderPage: async () => Buffer.from('jpeg-stub')
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    server,
    base,
    async close() {
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
  };
}

async function reqJson(url, options) {
  const res = await fetch(url, options);
  const data = await res.json();
  return { status: res.status, data };
}

test('PDF 意图批注：CRUD、版本指纹隔离、高亮不等于知识点（仅 remember 进复习队列）、跨重启持久化', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kf-annotations-'));
  let srv = await start(directory);
  try {
    // 1. 静态前端模块可正常返回
    const jsRes = await fetch(srv.base + '/annotations.js');
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get('content-type') || '', /javascript/);

    const materialId = 'mat-control-101';
    const shaV1 = 'a'.repeat(64);
    const shaV2 = 'b'.repeat(64);

    // 2. 创建普通高亮（highlight）与重点（important），验证绝不产生复习队列债务
    const c1 = await reqJson(srv.base + '/api/annotations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        learnerId: 'me',
        materialId,
        sha256: shaV1,
        page: 3,
        exact: '闭环极点全部位于复平面左半部是线性定常系统稳定的充要条件',
        prefix: '劳斯判据指出',
        suffix: '否则系统不稳定',
        rects: [[0.12, 0.24, 0.68, 0.032], [0.12, 0.28, 0.45, 0.032]],
        intent: 'highlight',
        note: ''
      })
    });
    assert.equal(c1.status, 201);
    assert.match(c1.data.id, /^ann_/);
    assert.equal(c1.data.intent, 'highlight');
    assert.equal(c1.data.reviewCardId, null);
    assert.equal(c1.data.rects.length, 2);

    const c2 = await reqJson(srv.base + '/api/annotations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        learnerId: 'me',
        materialId,
        sha256: shaV1,
        page: 3,
        exact: '零阶保持器引入相位滞后',
        rects: [[0.15, 0.50, 0.52, 0.03]],
        intent: 'important',
        note: '离散系统常考'
      })
    });
    assert.equal(c2.status, 201);
    assert.equal(c2.data.reviewCardId, null);

    // 确认复习队列为空（高亮 != 知识点）
    const qEmpty = await reqJson(srv.base + '/api/learner/review-queue?learnerId=me&includeUpcoming=1');
    assert.equal(qEmpty.status, 200);
    assert.equal(qEmpty.data.items.length, 0);

    // 3. 升级 c1 意图为 remember，验证生成 FSRS 复习卡且不重复生成
    const p1 = await reqJson(srv.base + `/api/annotations/${c1.data.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        learnerId: 'me',
        intent: 'remember',
        note: '一定要记住：全部左半平面'
      })
    });
    assert.equal(p1.status, 200);
    assert.equal(p1.data.intent, 'remember');
    assert.ok(p1.data.reviewCardId, '标记 remember 后应生成 FSRS 复习卡 ID');

    const firstCardId = p1.data.reviewCardId;
    const qAfter = await reqJson(srv.base + '/api/learner/review-queue?learnerId=me&includeUpcoming=1');
    assert.equal(qAfter.data.items.length, 1);
    assert.equal(qAfter.data.items[0].cardId, firstCardId);

    // 再次编辑便签，不应重复生成第二张复习卡
    const p2 = await reqJson(srv.base + `/api/annotations/${c1.data.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        learnerId: 'me',
        intent: 'remember',
        note: '补充：含虚轴极点为临界稳定'
      })
    });
    assert.equal(p2.status, 200);
    assert.equal(p2.data.reviewCardId, firstCardId);
    const qAfterEdit = await reqJson(srv.base + '/api/learner/review-queue?learnerId=me&includeUpcoming=1');
    assert.equal(qAfterEdit.data.items.length, 1);

    // 4. 版本指纹隔离：同 materialId 换新版 sha256 时不混入旧版批注
    const listV1 = await reqJson(
      srv.base + `/api/annotations?materialId=${materialId}&page=3&sha256=${shaV1}&learnerId=me`
    );
    assert.equal(listV1.status, 200);
    assert.equal(listV1.data.annotations.length, 2);

    const listV2 = await reqJson(
      srv.base + `/api/annotations?materialId=${materialId}&page=3&sha256=${shaV2}&learnerId=me`
    );
    assert.equal(listV2.status, 200);
    assert.equal(listV2.data.annotations.length, 0);

    // 5. 学习者隔离：peer 既看不到也不能改/删 me 的批注
    const listPeer = await reqJson(
      srv.base + `/api/annotations?materialId=${materialId}&page=3&sha256=${shaV1}&learnerId=peer`
    );
    assert.equal(listPeer.data.annotations.length, 0);

    const patchPeer = await reqJson(srv.base + `/api/annotations/${c2.data.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ learnerId: 'peer', intent: 'confused' })
    });
    assert.equal(patchPeer.status, 400);

    const delPeer = await reqJson(srv.base + `/api/annotations/${c2.data.id}?learnerId=peer`, {
      method: 'DELETE'
    });
    assert.equal(delPeer.data.removed, false);

    // 6. 删除 c2（me 本人操作成功）
    const delMe = await reqJson(srv.base + `/api/annotations/${c2.data.id}?learnerId=me`, {
      method: 'DELETE'
    });
    assert.equal(delMe.status, 200);
    assert.equal(delMe.data.removed, true);

    // 7. 跨重启持久化验证
    await srv.close();
    srv = await start(directory);

    const afterRestart = await reqJson(
      srv.base + `/api/annotations?materialId=${materialId}&page=3&sha256=${shaV1}&learnerId=me`
    );
    assert.equal(afterRestart.status, 200);
    assert.equal(afterRestart.data.annotations.length, 1);
    assert.equal(afterRestart.data.annotations[0].id, c1.data.id);
    assert.equal(afterRestart.data.annotations[0].intent, 'remember');
    assert.equal(afterRestart.data.annotations[0].note, '补充：含虚轴极点为临界稳定');
    assert.equal(afterRestart.data.annotations[0].reviewCardId, firstCardId);
  } finally {
    await srv.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('PDF 意图批注：非法意图、非法页码与非法矩形参数被安全校验拦截/清洗', { timeout: 15000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kf-annotations-val-'));
  const srv = await start(directory);
  try {
    const badIntent = await reqJson(srv.base + '/api/annotations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ materialId: 'm1', page: 1, exact: 'abc', intent: 'hacked' })
    });
    assert.equal(badIntent.status, 400);

    const badPage = await reqJson(srv.base + '/api/annotations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ materialId: 'm1', page: 0, exact: 'abc', intent: 'highlight' })
    });
    assert.equal(badPage.status, 400);

    // 混入越界 rects，合法的保留，非法的过滤
    const mixedRects = await reqJson(srv.base + '/api/annotations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        materialId: 'm1',
        page: 2,
        exact: '有效标注',
        rects: [[-0.5, 0.1, 0.2, 0.1], [0.1, 0.2, 0.3, 0.04], ['nan', 0, 1, 1]],
        intent: 'confused'
      })
    });
    assert.equal(mixedRects.status, 201);
    assert.deepEqual(mixedRects.data.rects, [[0.1, 0.2, 0.3, 0.04]]);
  } finally {
    await srv.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  }
});
