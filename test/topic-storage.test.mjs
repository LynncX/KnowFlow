import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPractice } from '../legacy/practice.mjs';
import { DatabaseSync } from 'node:sqlite';

test('最新诊断原件已失效时，按点回退到仍可作答的上一轮', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'kf-fallback-'));
  const sources = new Set(['a', 'b']);
  const db = openPractice(folder, id => sources.has(id));
  t.after(async () => { db.close(); await rm(folder, { recursive: true, force: true }); });
  const start = id => db.startSort({ id, name: id, kind: 'pdf', pages: ['规则', '示例'] },
    { definition: 1, exchange: 2 });
  const first = start('a'), last = start('b');
  const current = () => db.reviews().skills[0].diagnosis;
  assert.equal(current().sessionId, last.sessionId);
  sources.delete('b');
  assert.equal(current().sessionId, first.sessionId);
  sources.delete('a');
  assert.equal(current().sessionId, last.sessionId);
  assert.equal(current().available, false);
});

test('摘要和复习队列使用同一数据库快照，其他连接提交后下一次读取可见', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'kf-snapshot-'));
  const writer = new DatabaseSync(join(folder, 'practice.sqlite'));
  writer.exec('PRAGMA journal_mode = WAL');
  let interrupt;
  const db = openPractice(folder, () => { interrupt?.(); return true; });
  t.after(async () => { writer.close(); db.close(); await rm(folder, { recursive: true, force: true }); });
  const first = db.startSort({ id: 'a', name: 'a', kind: 'pdf', pages: ['规则', '示例'] },
    { definition: 1, exchange: 2 });
  interrupt = () => {
    interrupt = null;
    writer.exec("INSERT INTO practice_sessions SELECT 'later', learner, snapshot, attempts, updated + 1 FROM practice_sessions");
  };
  const result = db.summary();
  assert.equal(result.sessions[0].sessionId, first.sessionId);
  assert.equal(result.review.skills[0].diagnosis.sessionId, first.sessionId);
  assert.equal(db.reviews().skills[0].diagnosis.sessionId, 'later');
});

test('本地题干索引覆盖模型上下文之外的轮次，重复时整组回滚', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'kf-unique-'));
  const db = openPractice(folder, () => true);
  t.after(async () => { db.close(); await rm(folder, { recursive: true, force: true }); });
  const item = { id: 'pdf', kind: 'pdf', pages: ['示例'], name: '示例' };
  const batch = n => [1, 2, 3].map(i => ({
    prompt: n + '题' + i, options: ['甲', '乙', '丙', '丁'], answer: 2, explanation: '理由'
  }));
  const { skill } = db.saveTopic(db.prepareTopic(item, { title: '概念', page: 1 }), batch(1));
  const next = () => db.prepareTopic(item, { skill, page: 1 });
  for (const n of [2, 3, 4]) db.saveTopic(next(), batch(n));
  const draft = next();
  assert.equal(draft.previous.length, 9);
  assert.ok(!draft.previous.includes('1题3'));
  const repeated = batch(5);
  repeated[2].prompt = ' １ 题 ３';
  assert.throws(() => db.saveTopic(draft, repeated), { status: 422 });
  assert.equal(db.history().length, 4);
  db.saveTopic(draft, batch(5));
  assert.equal(db.history().length, 5);
});

test('模型运行期间原件失效，登记和首轮快照一起取消。视频证据保留时间和第三选项', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'kf-topic-'));
  let valid = true;
  const db = openPractice(folder, () => valid);
  t.after(async () => { db.close(); await rm(folder, { recursive: true, force: true }); });
  const item = { id: 'video', kind: 'video', name: '示例', duration: 120 };
  const questions = [1, 2, 3].map(i => ({ prompt: '题' + i, options: ['A', 'B', 'C', 'D'], answer: 2, explanation: '理由' }));
  const draft = db.prepareTopic(item, { learner: 'me', title: '例题', time: 41.5 });
  valid = false;
  assert.throws(() => db.saveTopic(draft, questions), { status: 410 });
  assert.equal(db.reviews('me').skills.length, 2);
  assert.deepEqual(db.history('me'), []);
  valid = true;
  const { sessionId } = db.saveTopic(draft, questions);
  db.submit({ sessionId, stage: 'first', answers: [0] });
  const result = db.submit({ sessionId, stage: 'followup', answers: [2, 3] });
  assert.deepEqual(result.attempts[1].correct, [true, false]);
  assert.equal(result.source.time, 41.5);
  assert.deepEqual(db.history('peer'), []);
});
