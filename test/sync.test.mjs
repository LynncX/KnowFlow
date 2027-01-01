import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { makeServer } from '../server.mjs';
import { isPrivateHost } from '../legacy/sync.mjs';

test('isPrivateHost accepts loopback and RFC1918 LAN ranges while rejecting public hosts', () => {
  assert.equal(isPrivateHost('127.0.0.1:8787'), true);
  assert.equal(isPrivateHost('localhost:8787'), true);
  assert.equal(isPrivateHost('192.168.1.25:8787'), true);
  assert.equal(isPrivateHost('10.0.2.2:8787'), true);
  assert.equal(isPrivateHost('172.16.4.8:8787'), true);
  assert.equal(isPrivateHost('172.31.255.1:8787'), true);
  assert.equal(isPrivateHost('172.32.0.1:8787'), false);
  assert.equal(isPrivateHost('example.org:8787'), false);
  assert.equal(isPrivateHost('8.8.8.8:8787'), false);
});

test('Multi-device sync: 6-digit pairing, offline pull/push idempotency, PC<->Android handoff, photo capture & revoke', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'knowflow-sync-'));
  const directory = join(temp, 'library');
  let clock = Date.UTC(2026, 11, 29, 8, 0, 0);
  const server = await makeServer({ directory, aiEnabled: false, allowLan: true, now: () => clock });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  const req = (path, opts = {}) => fetch(base + path, opts);
  const asJson = async (res, status = 200) => {
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data));
    return data;
  };
  const post = (path, body, token = '') => req(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body)
  });

  try {
    // 1. Verify mobile web assets & manifest load cleanly
    for (const asset of ['/mobile', '/mobile.js', '/mobile.css', '/manifest.json']) {
      assert.equal((await req(asset)).status, 200);
    }

    // 2. Desktop generates 6-digit pairing code; Android completes pairing and receives Bearer token.
    const started = await asJson(await post('/api/sync/pair/start', {}));
    assert.match(started.code, /^\d{6}$/);
    assert.equal(started.allowLan, true);

    // Wrong code is rejected
    await asJson(await post('/api/sync/pair/complete', { code: '000000', deviceName: 'Rogue' }), 400);

    const paired = await asJson(await post('/api/sync/pair/complete', {
      code: started.code,
      deviceName: 'OPPO Find X8',
      platform: 'android'
    }));
    assert.ok(paired.token.startsWith('kf_'));
    assert.equal(paired.deviceName, 'OPPO Find X8');

    // Code is single-use: replaying it must fail
    await asJson(await post('/api/sync/pair/complete', { code: started.code, deviceName: 'Replay' }), 400);

    const devices0 = await asJson(await req('/api/sync/devices'));
    assert.equal(devices0.devices.length, 1);
    assert.equal(devices0.devices[0].deviceId, paired.deviceId);

    // 3. Seed material + review card on desktop, then report desktop reading handoff.
    const md = '# 第1章 梯度下降\n学习率过大可能导致参数更新在极小值附近震荡甚至发散。';
    const mat = await asJson(await req('/api/media?name=' + encodeURIComponent('优化笔记.md') + '&series=' + encodeURIComponent('深度学习'), {
      method: 'POST', body: md
    }), 201);

    await asJson(await post('/api/learner/events', {
      learnerId: 'me',
      eventType: 'attempt',
      materialId: mat.id,
      conceptName: '梯度下降',
      correct: false,
      misconception: '误以为学习率越大收敛一定越快',
      card: {
        prompt: '梯度下降中学习率过大会发生什么？',
        options: ['一定更快收敛', '可能震荡甚至发散', '梯度变为零', '无影响'],
        answer: 1,
        explanation: '步长过大会越过最优点导致震荡或发散。'
      },
      now: clock
    }));

    const handoffDesktop = await asJson(await post('/api/sync/handoff', {
      learnerId: 'me',
      materialId: mat.id,
      locator: { section: 'L1-L2' },
      deviceName: '实验室电脑'
    }));
    assert.equal(handoffDesktop.handoff.materialId, mat.id);

    // 4. Android pulls offline bundle (includes handoff + due FSRS card + materials).
    clock += 15 * 60_000;
    const bundle = await asJson(await req('/api/sync/pull?learnerId=me', {
      headers: { Authorization: `Bearer ${paired.token}` }
    }));
    assert.equal(bundle.handoff.deviceName, '实验室电脑');
    assert.equal(bundle.materials.length, 1);
    assert.equal(bundle.reviewQueue.totalDue, 1);
    const cardId = bundle.reviewQueue.items[0].cardId;

    // 5. Simulate offline commuter review + handoff update, then push batch TWICE to verify idempotency.
    const ops = [
      { opId: 'mob_op_1', type: 'review_submit', cardId, selectedOption: 1, timestamp: clock + 60_000 },
      { opId: 'mob_op_2', type: 'handoff', materialId: mat.id, locator: { section: 'L1-L2' }, timestamp: clock + 120_000 }
    ];
    const push1 = await asJson(await post('/api/sync/push', { learnerId: 'me', operations: ops }, paired.token));
    assert.equal(push1.appliedCount, 2);
    assert.equal(push1.skippedDuplicates, 0);
    assert.equal(push1.reviewQueue.totalDue, 0, 'Card answered right should leave immediate due queue');

    // Replaying exact same offline batch (e.g. flaky network retry) must be 100% idempotent!
    const push2 = await asJson(await post('/api/sync/push', { learnerId: 'me', operations: ops }, paired.token));
    assert.equal(push2.appliedCount, 0);
    assert.equal(push2.skippedDuplicates, 2);

    // Handoff is now updated to OPPO Find X8!
    const handoffNow = await asJson(await req('/api/sync/handoff?learnerId=me'));
    assert.equal(handoffNow.handoff.deviceName, 'OPPO Find X8');

    // 6. Classroom photo + note capture from mobile automatically indexes into SQLite FTS5!
    // Minimal 1x1 valid PNG payload in base64.
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const cap = await asJson(await post('/api/sync/capture', {
      learnerId: 'me',
      title: '黑板板书：拉格朗日乘子法',
      series: '最优化课堂',
      noteText: '约束优化问题引入拉格朗日乘子将等式约束转化为无约束驻点求解。',
      imageBase64: tinyPng
    }, paired.token), 201);
    assert.equal(cap.hasImage, true);
    assert.ok(cap.imageUrl);

    // Verify captured image is servable & captured note is immediately searchable from desktop FTS5!
    const imgRes = await req(cap.imageUrl);
    assert.equal(imgRes.status, 200);
    const searchCap = await asJson(await req('/api/search?q=' + encodeURIComponent('拉格朗日乘子')));
    assert.ok(searchCap.results.some(r => r.materialId === cap.materialId));

    // 7. Revoke paired device.
    const revoked = await asJson(await req(`/api/sync/devices/${paired.deviceId}`, { method: 'DELETE' }));
    assert.equal(revoked.removed, true);
    const devicesAfter = await asJson(await req('/api/sync/devices'));
    assert.equal(devicesAfter.devices.length, 0);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
});
