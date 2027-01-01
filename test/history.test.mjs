import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPractice } from '../legacy/practice.mjs';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { makeServer } from '../server.mjs';

const pdf = { id: 'lesson', name: '排序.pdf', kind: 'pdf', pages: ['定义', '交换'] };
const input = { learner: 'me', definition: 1, exchange: 2 };

test('旧库重开时补齐复习和父记录索引，不改动原有练习或排序', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'kf-index-'));
  let practice = openPractice(dir, () => true);
  const file = join(dir, 'practice.sqlite');
  let sql = new DatabaseSync(file);
  t.after(async () => {
    practice.close();
    sql.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { sessionId } = practice.startSort(pdf, input);
  practice.submit({ sessionId, stage: 'first', answers: [1] });
  const child = practice.retest({ sessionId });
  const original = practice.history('me');
  practice.close();
  sql.exec('DROP INDEX IF EXISTS practice_by_skill; DROP INDEX IF EXISTS practice_by_parent;');
  sql.close();
  practice = openPractice(dir, () => true);
  sql = new DatabaseSync(file);
  assert.deepEqual(practice.history('me'), original);
  assert.equal(practice.reviews('me').activeId, child.sessionId);
  assert.equal(practice.detail('me', sessionId).child.sessionId, child.sessionId);
  const plan = predicate => sql.prepare('EXPLAIN QUERY PLAN SELECT * FROM practice_sessions WHERE learner = ? AND '
    + predicate).all('me', sessionId).map(row => row.detail).join(' ');
  assert.match(plan("json_extract(snapshot, '$.parentId') = ? LIMIT 1"), /practice_by_parent/);
  for (const filter of ['', " AND attempts != '[]'"]) {
    const steps = plan("json_extract(snapshot, '$.skill') = ?" + filter + ' ORDER BY rowid DESC LIMIT 1');
    assert.match(steps, /practice_by_skill/);
    assert.doesNotMatch(steps, /TEMP B-TREE/);
  }
});

test('历史和复习队列在一次读取中共享原件检查，跨请求不复用', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'kf-history-'));
  let checks = 0, exists = true;
  const db = openPractice(dir, () => { checks++; return exists; });
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { sessionId } = db.startSort(pdf, input);
  const seed = new DatabaseSync(join(dir, 'practice.sqlite'));
  seed.exec(`WITH RECURSIVE copies(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM copies WHERE i < 998)
    INSERT INTO practice_sessions SELECT 'copy-' || i, learner, snapshot, attempts, updated
    FROM copies CROSS JOIN practice_sessions`);
  seed.close();
  db.submit({ sessionId, stage: 'first', answers: [1] });
  const active = db.retest({ sessionId });
  for (exists of [true, false]) {
    checks = 0;
    const data = db.overview('me');
    assert.equal(data.sessions.length, 1000);
    assert.ok(data.sessions.every(s => s.available === exists));
    assert.equal(data.review.activeId, exists ? active.sessionId : null);
    assert.equal(checks, 1);
    checks = 0;
    const result = db.summary('me');
    assert.equal(result.sessions.length, 30);
    assert.ok(result.sessions.every(s => s.available === exists));
    assert.equal(result.detail.available, exists);
    assert.equal(result.review.activeId, exists ? active.sessionId : null);
    assert.equal(checks, 1);
    assert.ok(Buffer.byteLength(JSON.stringify(result)) < 64 * 1024);
  }
});

test('HTTP: 摘要按同毫秒创建顺序分页，详情与核对页码按档案隔离', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'kf-pages-'));
  const server = await makeServer({ directory, aiEnabled: false, now: () => 1700000000000 });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  async function api(path, data, status = 200) {
    const response = await fetch(base + path, data && { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    assert.equal(response.status, status, path);
    return response.json();
  }
  const summary = 'practice?view=summary';
  const empty = await api(summary);
  assert.deepEqual(empty.sessions, []);
  assert.equal(empty.detail, null);
  assert.equal(empty.nextCursor, null);
  const item = await api('media/sample', {}, 201);
  const start = () => api('practice', { ...input, id: item.id }, 201);
  const first = await start();
  const pending = await api('attempts', { sessionId: first.sessionId, stage: 'first', answers: [0] });
  const detail = 'practice/' + first.sessionId;
  assert.deepEqual(await api(detail), pending);
  assert.equal(pending.stage, 'followup');
  assert.equal(pending.attempts[0].questions[0].answer, undefined);
  assert.equal(pending.questions[0].explanation, undefined);
  assert.equal(pending.child, null);
  assert.equal(pending.cursor, first.cursor);
  await api(detail + '?learner=peer', null, 404);
  await api('attempts', { sessionId: first.sessionId, stage: 'followup', answers: [1, 0] });
  const other = await start();
  const child = await api('retests', { sessionId: first.sessionId });
  assert.deepEqual((await api(detail)).child, { sessionId: child.sessionId, stage: 'first' });
  const page = await api(summary + '&limit=1');
  assert.equal(page.sessions.length, 1);
  assert.deepEqual(page.detail, child);
  assert.equal(page.review.activeId, child.sessionId);
  assert.equal(page.nextCursor, child.cursor);
  assert.equal(page.sessions[0].position, child.position);
  assert.ok(child.position > other.position && other.position > first.position);
  assert.equal(page.sessions[0].score, null);
  assert.equal(page.sessions[0].attemptCount, 0);
  const next = cursor => summary + '&limit=1&cursor=' + encodeURIComponent(cursor);
  const second = await api(next(page.nextCursor));
  assert.deepEqual(Object.keys(second).sort(), ['nextCursor', 'sessions']);
  assert.equal(second.sessions[0].sessionId, other.sessionId);
  const last = await api(next(second.nextCursor));
  assert.equal(last.nextCursor, null);
  assert.equal(last.sessions[0].sessionId, first.sessionId);
  assert.equal(last.sessions[0].recommendationTitle, '先看首轮交换');
  assert.equal(last.sessions[0].attemptCount, 2);
  const bindings = 'practice?view=bindings&source=' + item.id;
  assert.deepEqual(await api(bindings), { pages: { definition: 1, exchange: 2 } });
  assert.deepEqual(await api(bindings + '&learner=peer'), { pages: null });
  const graded = await api('attempts', { sessionId: child.sessionId, stage: 'first', answers: [1, 1, 0] });
  await api('attempts', { sessionId: child.sessionId, stage: 'correction', answers: [1, 0, 0] });
  const list = await api(summary + '&includeDetail=0&limit=50');
  assert.equal('detail' in list, false);
  assert.equal(list.review.mastery.score, graded.attempts[0].outcome.score);
  assert.equal(list.sessions[0].score, 2);
  assert.equal(list.sessions[0].attemptCount, 2);
  assert.doesNotMatch(JSON.stringify(list.sessions), /"questions"|"attempts"|"answers?"|"explanation"|"snapshot"|"options"/);
  assert.deepEqual((await api(detail)).child, { sessionId: child.sessionId, stage: 'done' });
  assert.equal((await api('practice')).sessions.length, 3);
  await api(next(page.nextCursor) + '&learner=peer', null, 400);
  for (const option of ['cursor=', 'cursor=bad', 'learner=unknown', 'limit=0', 'limit=2.5', 'limit=51', 'limit=abc']) {
    await api(summary + '&' + option, null, 400);
  }
});
