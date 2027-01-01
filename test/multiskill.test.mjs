import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { makeServer } from '../server.mjs';
import { makeVariant } from '../legacy/variants.mjs';

const stability = 'selection-sort-stability', exchange = 'selection-sort-exchange';
const midnight = new Date(2027, 0, 1).getTime();
const pages = skill => ({ definition: skill === exchange ? 1 : 2, exchange: 3 });
const state = (review, skill) => review.skills.find(s => s.id === skill);

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'kf-skills-'));
  let server, base, now = midnight - 1;
  async function stop() {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
  t.after(async () => {
    await stop();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  async function boot(time = now) {
    await stop();
    now = time;
    server = await makeServer({ directory, complete: null, now: () => now });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = 'http://127.0.0.1:' + server.address().port + '/api/';
  }
  async function api(path, data, status = 200) {
    const response = await fetch(base + path, data && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
    });
    const result = await response.json();
    assert.equal(response.status, status, path + ' ' + (result.error ?? ''));
    return result;
  }
  await boot();
  const { id } = await api('media/sample', {}, 201);
  const start = (skill, learner = 'me', source = id) =>
    api('practice', { learner, id: source, skill, ...pages(skill) }, 201);
  const submit = ({ learner, sessionId, skill, stage }, answers, status) =>
    api('attempts', { learner, sessionId, skill, stage, answers }, status);
  const retest = ({ learner, sessionId, skill }, status) => api('retests', { learner, sessionId, skill }, status);
  const diagnose = async (skill, learner) => submit(await start(skill, learner), [1]);
  const remove = () => fetch(base + 'media/' + id, { method: 'DELETE' });
  return { api, boot, stop, directory, id, start, submit, retest, diagnose, remove };
}

test('HTTP 同一档案两点独立判分、重练和编号，跨午夜重启后分别完成复习', async t => {
  const { api, boot, diagnose, submit, retest } = await fixture(t);
  const a = await diagnose(stability), b = await diagnose(exchange);
  const first = await retest(a), second = await retest(b);
  assert.equal((await retest(b)).sessionId, second.sessionId);
  await retest(await diagnose(exchange), 409);
  const reviews = () => api('reviews?learner=me');
  const ongoing = await reviews();
  assert.equal(ongoing.activeId, first.sessionId);
  assert.equal(state(ongoing, exchange).activeId, second.sessionId);
  assert.equal((await api('reviews?learner=me&skill=' + exchange)).activeId, second.sessionId);

  const { makeExchangeVariant } = await import('../legacy/exchange.mjs');
  function key(session, skill, index) {
    assert.equal(session.skill, skill);
    const questions = skill === exchange ? makeExchangeVariant(index) : makeVariant(index);
    assert.deepEqual(session.questions, questions.map(({ prompt, options }) => ({ prompt, options })));
    return questions.map(q => q.answer);
  }
  const correct = key(second, exchange, 0), wrong = [...correct];
  wrong[0] = (wrong[0] + 1) % second.questions[0].options.length;
  await submit(second, wrong);
  await submit(first, key(first, stability, 0));
  const mixed = await reviews();
  assert.equal(state(mixed, stability).mastery.level, 'passed');
  assert.equal(state(mixed, exchange).mastery.score, 2);
  assert.equal(state(mixed, exchange).tasks[0].kind, 'retry');
  assert.equal(state(mixed, exchange).tasks[0].ready, true);
  await retest(first, 409);
  const peer = await retest(await diagnose(exchange, 'peer'));
  key(peer, exchange, 0);
  const retry = await retest(second);
  assert.equal(retry.mode, 'retry');
  await submit(retry, key(retry, exchange, 1));
  await submit({ ...second, stage: 'correction' }, correct);
  const scheduled = await reviews();
  for (const session of [first, retry]) {
    const { mastery, tasks } = state(scheduled, session.skill);
    assert.equal(mastery.evidenceId, session.sessionId);
    assert.deepEqual(tasks.map(task => [task.kind, task.ready, task.dueAt]), [['tomorrow', false, midnight]]);
  }

  await boot(midnight);
  const due = await reviews();
  for (const skill of [stability, exchange]) assert.equal(state(due, skill).tasks[0].ready, true);
  const tomorrowA = await retest(first), tomorrowB = await retest(retry);
  assert.equal(tomorrowA.mode, 'tomorrow');
  assert.equal(tomorrowB.mode, 'tomorrow');
  await submit(tomorrowB, key(tomorrowB, exchange, 2));
  const partial = await reviews();
  assert.equal(state(partial, stability).activeId, tomorrowA.sessionId);
  assert.equal(state(partial, exchange).mastery.level, 'verified');
  assert.deepEqual(state(partial, exchange).tasks, []);
  await submit(tomorrowA, key(tomorrowA, stability, 1));
  assert.ok((await reviews()).skills.every(s => s.mastery.level === 'verified' && !s.tasks.length));
  assert.equal(state(await api('reviews?learner=peer'), exchange).activeId, peer.sessionId);
});

test('HTTP 拒绝未知和伪造的知识点，重放已提交或已开题的请求也校验归属', async t => {
  const { api, id, start, submit, retest } = await fixture(t);
  await api('practice', { id, skill: 'unknown', ...pages(stability) }, 400);
  for (const path of ['reviews?', 'practice?view=summary&', 'practice?view=bindings&source=' + id + '&']) {
    await api(path + 'skill=unknown', null, 400);
  }
  const original = await start(exchange);
  const forged = { ...original, skill: stability };
  await submit(forged, [1], 400);
  const done = await submit(original, [1]);
  await submit(forged, [1], 400);
  await retest(forged, 400);
  await retest({ ...done, learner: 'peer' }, 404);
  const child = await retest({ ...done, skill: undefined });
  assert.equal(child.skill, exchange);
  await retest(forged, 400);
  assert.equal((await api('practice?learner=me')).sessions.length, 2);
});

test('HTTP 历史按点跨页读取，游标、诊断和同一课件的页码分别归属各点', async t => {
  const { api, id, start, submit } = await fixture(t);
  const first = await start();
  const pending = await submit(await start(exchange), [0]);
  const last = await start(stability);
  assert.equal(first.skill, stability);
  assert.equal(pending.stage, 'followup');
  assert.doesNotMatch(JSON.stringify(pending), /"answer"|"explanation"/);
  const summary = 'practice?view=summary&learner=me&limit=1';
  const page = await api(summary + '&skill=' + stability);
  assert.equal(page.detail.sessionId, last.sessionId);
  assert.equal(page.sessions[0].skill, stability);
  assert.equal(state(page.review, exchange).diagnosis.sessionId, pending.sessionId);
  assert.equal(state(page.review, exchange).diagnosis.stage, 'followup');
  assert.ok(page.nextCursor);
  const next = summary + '&cursor=' + encodeURIComponent(page.nextCursor);
  const end = await api(next + '&skill=' + stability);
  assert.equal(end.sessions[0].sessionId, first.sessionId);
  assert.equal(end.nextCursor, null);
  await api(next + '&skill=' + exchange, null, 400);
  await api(next, null, 400);
  const filtered = await api(summary + '&skill=' + exchange);
  assert.deepEqual(filtered.sessions.map(s => s.sessionId), [pending.sessionId]);
  assert.equal(filtered.nextCursor, null);
  const bindings = 'practice?view=bindings&source=' + id;
  for (const skill of [stability, exchange]) {
    assert.deepEqual((await api(bindings + '&skill=' + skill)).pages, pages(skill));
    assert.equal((await api(bindings + '&learner=peer&skill=' + skill)).pages, null);
  }
});

test('HTTP 删除原件保留成绩，同名重导后旧任务和未交卷题组都不阻塞新题', async t => {
  const { api, id, start, diagnose, submit, retest, remove } = await fixture(t);
  const passed = await retest(await diagnose(stability));
  const pending = await retest(await diagnose(exchange));
  await submit(passed, makeVariant(0).map(q => q.answer));
  assert.equal((await remove()).status, 200);
  const replacement = await api('media/sample', {}, 201);
  assert.notEqual(replacement.id, id);
  const review = await api('reviews');
  assert.equal(state(review, stability).mastery.evidenceId, passed.sessionId);
  assert.equal(state(review, stability).tasks[0].available, false);
  assert.equal(state(review, exchange).activeId, null);
  assert.equal(state(review, exchange).diagnosis.available, false);
  await retest(passed, 410);
  await submit(pending, [0, 0, 0], 410);
  for (const skill of [stability, exchange]) {
    const fresh = await submit(await start(skill, 'me', replacement.id), [1]);
    assert.equal((await retest(fresh)).source.id, replacement.id);
  }
  const old = await api('practice/' + passed.sessionId);
  assert.equal(old.source.id, id);
  assert.equal(old.available, false);
  assert.equal(old.attempts[0].outcome.score, 3);
});

test('SQLite 旧诊断无 skill 时归入稳定性，保留原始快照、追问和已有复测', async t => {
  const { api, boot, stop, directory, id, start, diagnose, submit, retest } = await fixture(t);
  const graded = await retest(await diagnose(stability));
  await submit(graded, makeVariant(0).map(q => q.answer));
  const pending = await submit(await start(stability), [0]);
  await stop();
  const sql = new DatabaseSync(join(directory, 'practice.sqlite'));
  try {
    sql.exec(`UPDATE practice_sessions SET snapshot = json_remove(snapshot, '$.skill')
      WHERE json_extract(snapshot, '$.kind') = 'sort'`);
    const records = sql.prepare('SELECT * FROM practice_sessions ORDER BY rowid');
    const before = records.all();
    await boot();
    const page = await api('practice?view=summary&skill=' + stability);
    assert.equal(page.sessions.length, 3);
    assert.ok(page.sessions.every(s => s.skill === stability));
    assert.equal(page.detail.skill, stability);
    assert.equal(page.review.mastery.evidenceId, graded.sessionId);
    assert.equal(state(page.review, stability).diagnosis.sessionId, pending.sessionId);
    assert.equal(state(page.review, exchange).diagnosis, null);
    assert.deepEqual((await api('practice?view=summary&skill=' + exchange)).sessions, []);
    assert.deepEqual((await api('practice?view=bindings&source=' + id)).pages, pages(stability));
    assert.deepEqual(records.all(), before);
    assert.equal((await submit(pending, [0, 1])).stage, 'done');
  } finally {
    sql.close();
  }
});
