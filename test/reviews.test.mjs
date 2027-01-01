import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { makeServer } from '../server.mjs';
import { makeVariant } from '../legacy/variants.mjs';

test('HTTP: 换例、订正与重练分开计分，次日零点开放复习，跨重启和档案独立', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'knowflow-reviews-'));
  let now = new Date(2026, 11, 31, 22, 30).getTime();
  const midnight = new Date(2027, 0, 1).getTime();
  let server, base;
  async function boot() {
    server = await makeServer({ directory, aiEnabled: false, now: () => now });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = 'http://127.0.0.1:' + server.address().port;
  }
  async function stop() {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
  t.after(async () => {
    await stop();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  async function api(path, data, expected = 200) {
    const response = await fetch(base + '/api/' + path, data && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
    });
    const body = await response.json();
    assert.equal(response.status, expected, path + ' ' + JSON.stringify(body));
    return body;
  }
  const reviews = (learner = 'me') => api('reviews?learner=' + learner);
  const answer = ({ learner, sessionId, stage }, answers, status) =>
    api('attempts', { learner, sessionId, stage, answers }, status);
  const key = index => makeVariant(index).map(q => q.answer);
  async function open({ learner, sessionId }, mode, index) {
    const input = { learner, sessionId };
    const session = await api('retests', input);
    assert.equal(session.kind, 'assessment');
    assert.equal(session.stage, 'first');
    assert.equal(session.mode, mode);
    assert.deepEqual(session.questions, makeVariant(index).map(({ prompt, options }) => ({ prompt, options })));
    assert.equal((await api('retests', input)).sessionId, session.sessionId);
    assert.equal((await reviews(learner)).activeId, session.sessionId);
    return session;
  }

  await boot();
  const pdf = await api('media/sample', {}, 201);
  const start = learner => api('practice', { learner, id: pdf.id, ...pdf.suggestedPages }, 201);
  const diagnosis = await answer(await answer(await start('me'), [0]), [0, 1]);
  assert.equal((await reviews()).mastery.level, 'unassessed');
  const first = await open(diagnosis, 'retest', 0);
  const wrong = [1, 1, 0];
  const failed = await answer(first, wrong);
  assert.equal(failed.stage, 'done');
  assert.deepEqual(failed.attempts[0].correct, [true, false, true]);
  const pending = await reviews();
  assert.equal(pending.mastery.level, 'needs_work');
  assert.equal(pending.mastery.evidenceId, first.sessionId);
  assert.equal(pending.tasks.length, 1);
  assert.equal(pending.tasks[0].kind, 'retry');
  assert.equal(pending.tasks[0].ready, true);
  const correction = { ...first, stage: 'correction' };
  await answer(correction, wrong, 400);
  const fixed = await answer(correction, key(0));
  assert.deepEqual(fixed.attempts.map(a => a.answers), [wrong, key(0)]);
  assert.deepEqual((await answer(correction, key(0))).attempts, fixed.attempts);
  await answer(first, key(0), 409);
  assert.deepEqual((await reviews()).mastery, pending.mastery);
  assert.deepEqual((await reviews()).tasks, pending.tasks);

  const retry = await open(failed, 'retry', 1);
  const passed = await answer(retry, key(1));
  await answer(retry, key(1));
  const scheduled = await reviews();
  assert.equal(scheduled.mastery.level, 'passed');
  assert.equal(scheduled.tasks.length, 1);
  const [task] = scheduled.tasks;
  assert.equal(task.sessionId, retry.sessionId);
  assert.equal(task.kind, 'tomorrow');
  assert.equal(task.dueAt, midnight);
  assert.equal(task.ready, false);
  assert.deepEqual((await reviews('peer')).tasks, []);
  const peer = await open(await answer(await start('peer'), [1]), 'retest', 0);
  await answer(peer, key(0));

  now = midnight - 1;
  await api('retests', { learner: 'me', sessionId: passed.sessionId, now: midnight + 1 }, 409);
  assert.equal((await reviews()).tasks[0].ready, false);
  await stop();
  now = midnight;
  await boot();
  assert.equal((await reviews()).tasks[0].ready, true);
  const tomorrow = await open(passed, 'tomorrow', 2);
  await stop();
  await boot();
  assert.equal((await reviews()).activeId, tomorrow.sessionId);
  await answer(tomorrow, key(2));
  await answer(tomorrow, key(2));
  const complete = await reviews();
  assert.equal(complete.mastery.level, 'verified');
  assert.equal(complete.mastery.evidenceId, tomorrow.sessionId);
  assert.equal(complete.activeId, null);
  assert.deepEqual(complete.tasks, []);

  const peerReview = await open(peer, 'tomorrow', 1);
  const missed = key(1);
  missed[0] = 1 - missed[0];
  const missedSession = await answer(peerReview, missed);
  const again = await reviews('peer');
  assert.equal(again.mastery.level, 'needs_work');
  assert.equal(again.tasks.length, 1);
  assert.equal(again.tasks[0].kind, 'retry');
  assert.equal(again.tasks[0].ready, true);
  assert.deepEqual((await reviews()).tasks, []);
  const recovery = await open(missedSession, 'retry', 2);
  await answer(recovery, key(2));
  const next = await reviews('peer');
  assert.equal(next.mastery.level, 'passed');
  assert.equal(next.tasks[0].dueAt, new Date(2027, 0, 2).getTime());
  assert.equal(next.tasks[0].ready, false);
});
